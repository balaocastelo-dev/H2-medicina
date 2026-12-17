/**
 * Do preenchimento do médico até o PDF da ficha clínica.
 *
 * O defeito de 17/12/2026: a ficha emitida no fim do atendimento saía sem o
 * histórico, e um salvamento seguinte podia trocar coluna não enviada por
 * vazio. Aqui o banco é o de teste (PGlite). Nenhum dado de produção entra.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { saveConsultation, saveExamResult } from '@/modules/clinical/actions';
import { montarClinica, type Clinica, type Pessoa } from './clinica';
import { arquivosDoStorage } from '../integration/banco-vivo';
import { textoDoPdf } from '../integration/texto-do-pdf';

let c: Clinica;
let medico: Pessoa;

const HISTORIA = 'Hipertensão controlada desde 2018, cirurgia de joelho.';
const FAMILIA = 'Mãe diabética, pai hipertenso.';
const DIAGNOSTICO = 'Lombalgia mecânica.';
const CONDUTA = 'Analgésico se dor e reavaliação em 30 dias.';
const RECOMENDACAO = 'Evitar carga acima de 15 kg.';
const OBSERVACAO = 'Paciente colaborativo durante o exame.';
const ALTERACAO = 'Contratura paravertebral à direita.';
const HISTORIA_ANTERIOR = 'Histórico do atendimento anterior que não pode sumir.';

function form(campos: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(campos)) fd.set(k, v);
  return fd;
}

function fichaCompleta(attendanceId: string, extra: Record<string, string> = {}): FormData {
  const fd = form({
    attendance_id: attendanceId,
    clinical_history: HISTORIA,
    family_history: FAMILIA,
    diagnosis: DIAGNOSTICO,
    conduct: CONDUTA,
    recommendations: RECOMENDACAO,
    observations: OBSERVACAO,
    restrictions: 'Sem trabalho em altura neste ciclo.',
    verdict: 'apto_com_restricoes',
    valid_until: '2027-06-01',
    alteracoes_exame_fisico: ALTERACAO,
    'antecedentes_profissionais.acidente_trabalho': 'sim',
    'antecedentes_profissionais.uso_epi': 'sim',
    'antecedentes_pessoais.cirurgias': 'sim',
    'antecedentes_pessoais.alergias': 'não',
    'estilo_vida.tabagismo': 'Ex-fumante',
    'estilo_vida.alcool': 'Não',
    'exame_fisico.coluna': 'alterado',
    'exame_fisico.abdome': 'normal',
    ...extra,
  });
  fd.append('apto_altura', 'off');
  fd.append('apto_eletricidade', 'off');
  fd.append('apto_eletricidade', 'on');
  return fd;
}

beforeAll(async () => {
  c = await montarClinica();
  medico = await c.criarPessoa('Dra. Helena', 'helena.ficha@teste.local', 'medico_examinador');
}, 300_000);

afterAll(async () => {
  await c?.fechar();
});

async function preparar(rotulo: string) {
  const paciente = await c.um<{ id: string }>(`
    insert into public.patients
      (tenant_id, full_name, birth_date, gender, job_title, department, admission_date)
    values
      ('${c.tenant}', '${rotulo}', '1988-04-12', 'feminino', 'Operadora de máquinas', 'Produção', '2020-03-01')
    returning id`);

  const empresa = await c.um<{ id: string }>(`
    insert into public.companies (tenant_id, legal_name, trade_name)
    values ('${c.tenant}', 'Industria ${rotulo}', 'Industria ${rotulo}')
    returning id`);

  const agendamento = await c.um<{ id: string }>(`
    insert into public.appointments (tenant_id, patient_id, company_id, scheduled_at, attendance_kind)
    values ('${c.tenant}', '${paciente.id}', '${empresa.id}', '2026-12-17T12:00:00Z', 'periodico')
    returning id`);

  const atendimento = await c.um<{ id: string }>(`
    insert into public.attendances
      (tenant_id, patient_id, company_id, appointment_id, stage_code, origin_kind, procedure_code)
    values
      ('${c.tenant}', '${paciente.id}', '${empresa.id}', '${agendamento.id}',
       'aguardando_medico', 'particular', 'consulta_ocupacional')
    returning id`);

  await c.db.exec(`
    insert into public.triages (
      tenant_id, attendance_id, patient_id,
      blood_pressure_systolic, blood_pressure_diastolic,
      weight_kg, height_cm, heart_rate, temperature_c,
      hipertenso, observations
    ) values (
      '${c.tenant}', '${atendimento.id}', '${paciente.id}',
      128, 82, 74.5, 168, 72, 36.4, true, 'Sem queixa aguda na entrada.'
    )`);

  await c.db.exec(`
    insert into public.patient_exams
      (tenant_id, attendance_id, patient_id, exam_type_id, status)
    select '${c.tenant}', '${atendimento.id}', '${paciente.id}', et.id, 'pendente'
      from public.exam_types et
     where et.tenant_id = '${c.tenant}' and et.code = 'AUDIO'`);

  return { pacienteId: paciente.id, atendimentoId: atendimento.id };
}

describe('histórico da consulta sobrevive ao salvar, ao recarregar e à ficha', () => {
  it('o rascunho grava tudo e um envio parcial não apaga o que ficou de fora', async () => {
    const { atendimentoId } = await preparar('Paciente rascunho');

    const primeiro = await c.como(medico, () =>
      saveConsultation(null, fichaCompleta(atendimentoId)),
    );
    expect(primeiro.ok ? null : primeiro.error).toBeNull();

    const gravado = await c.um<{
      clinical_history: string;
      family_history: string;
      diagnosis: string;
      conduct: string;
      recommendations: string;
      observations: string;
      verdict: string;
      valid_until: string;
      apto_altura: boolean;
      apto_eletricidade: boolean;
      alteracoes_exame_fisico: string;
      antecedentes_profissionais: Record<string, string>;
      antecedentes_pessoais: Record<string, string>;
      estilo_vida: Record<string, string>;
      exame_fisico: Record<string, string>;
    }>(`
      select clinical_history, family_history, diagnosis, conduct, recommendations,
             observations, verdict, valid_until::text, apto_altura, apto_eletricidade,
             alteracoes_exame_fisico, antecedentes_profissionais, antecedentes_pessoais,
             estilo_vida, exame_fisico
        from public.medical_consultations
       where attendance_id = '${atendimentoId}'`);

    expect(gravado.clinical_history).toBe(HISTORIA);
    expect(gravado.family_history).toBe(FAMILIA);
    expect(gravado.diagnosis).toBe(DIAGNOSTICO);
    expect(gravado.conduct).toBe(CONDUTA);
    expect(gravado.recommendations).toBe(RECOMENDACAO);
    expect(gravado.observations).toBe(OBSERVACAO);
    expect(gravado.verdict).toBe('apto_com_restricoes');
    expect(gravado.valid_until.startsWith('2027-06-01')).toBe(true);
    expect(gravado.apto_altura).toBe(false);
    expect(gravado.apto_eletricidade).toBe(true);
    expect(gravado.alteracoes_exame_fisico).toBe(ALTERACAO);
    expect(gravado.antecedentes_profissionais.acidente_trabalho).toBe('sim');
    expect(gravado.antecedentes_pessoais.cirurgias).toBe('sim');
    expect(gravado.estilo_vida.tabagismo).toBe('Ex-fumante');
    expect(gravado.exame_fisico.coluna).toBe('alterado');

    await c.db.exec(`
      update public.medical_consultations
         set antecedentes_profissionais = antecedentes_profissionais
             || '{"exposicao_antiga":"benzeno em 2010"}'::jsonb
       where attendance_id = '${atendimentoId}'`);

    const parcial = await c.como(medico, () =>
      saveConsultation(
        null,
        form({
          attendance_id: atendimentoId,
          observations: 'Observação corrigida no retorno à ficha.',
          verdict: 'apto_com_restricoes',
        }),
      ),
    );
    expect(parcial.ok ? null : parcial.error).toBeNull();

    const deNovo = await c.um<{
      clinical_history: string;
      family_history: string;
      diagnosis: string;
      observations: string;
      valid_until: string;
      apto_eletricidade: boolean;
      alteracoes_exame_fisico: string;
      antecedentes_profissionais: Record<string, string>;
      exame_fisico: Record<string, string>;
    }>(`
      select clinical_history, family_history, diagnosis, observations,
             valid_until::text, apto_eletricidade, alteracoes_exame_fisico,
             antecedentes_profissionais, exame_fisico
        from public.medical_consultations
       where attendance_id = '${atendimentoId}'`);

    expect(deNovo.clinical_history).toBe(HISTORIA);
    expect(deNovo.family_history).toBe(FAMILIA);
    expect(deNovo.diagnosis).toBe(DIAGNOSTICO);
    expect(deNovo.observations).toBe('Observação corrigida no retorno à ficha.');
    expect(deNovo.valid_until.startsWith('2027-06-01')).toBe(true);
    expect(deNovo.apto_eletricidade).toBe(true);
    expect(deNovo.alteracoes_exame_fisico).toBe(ALTERACAO);
    expect(deNovo.exame_fisico.coluna).toBe('alterado');
    expect(deNovo.antecedentes_profissionais.acidente_trabalho).toBe('sim');
    expect(deNovo.antecedentes_profissionais.exposicao_antiga).toBe('benzeno em 2010');
  });

  it('recarregar a ficha e salvar de novo não perde resposta nem apaga a desmarcada', async () => {
    const { atendimentoId } = await preparar('Paciente recarga');
    await c.como(medico, () => saveConsultation(null, fichaCompleta(atendimentoId)));

    const recarregada = fichaCompleta(atendimentoId, {
      observations: 'Observação depois de reabrir o atendimento.',
      'estilo_vida.tabagismo': '',
    });
    const segunda = await c.como(medico, () => saveConsultation(null, recarregada));
    expect(segunda.ok ? null : segunda.error).toBeNull();

    const row = await c.um<{
      clinical_history: string;
      observations: string;
      estilo_vida: Record<string, string>;
      antecedentes_profissionais: Record<string, string>;
    }>(`
      select clinical_history, observations, estilo_vida, antecedentes_profissionais
        from public.medical_consultations
       where attendance_id = '${atendimentoId}'`);

    expect(row.clinical_history).toBe(HISTORIA);
    expect(row.observations).toBe('Observação depois de reabrir o atendimento.');
    expect(row.estilo_vida.tabagismo).toBeUndefined();
    expect(row.estilo_vida.alcool).toBe('Não');
    expect(row.antecedentes_profissionais.uso_epi).toBe('sim');
  });

  it('a ficha emitida ao finalizar contém o histórico, a triagem e o exame', async () => {
    const { atendimentoId } = await preparar('Paciente ficha');
    const exame = await c.um<{ id: string }>(
      `select id from public.patient_exams where attendance_id = '${atendimentoId}' limit 1`,
    );

    await c.como(medico, async () => {
      const resultado = await saveExamResult(
        exame.id,
        { od_1000: '15', oe_1000: '20' },
        'Limiares dentro da normalidade.',
        false,
        true,
      );
      expect(resultado.ok ? null : resultado.error).toBeNull();

      const fim = await saveConsultation(null, fichaCompleta(atendimentoId, { finalizar: 'sim' }));
      expect(fim.ok ? null : fim.error).toBeNull();
    });

    const doc = await c.um<{ bucket: string; file_path: string }>(`
      select bucket, file_path from public.documents
       where attendance_id = '${atendimentoId}' and kind = 'ficha_clinica'
       order by generated_at desc limit 1`);
    const bytes = arquivosDoStorage().get(`${doc.bucket}/${doc.file_path}`);
    expect(bytes, 'o PDF da ficha foi gravado no armazenamento').toBeTruthy();

    const texto = textoDoPdf(bytes!);
    expect(texto).toContain(HISTORIA);
    expect(texto).toContain(FAMILIA);
    expect(texto).toContain(DIAGNOSTICO);
    expect(texto).toContain(CONDUTA);
    expect(texto).toContain(RECOMENDACAO);
    expect(texto).toContain(OBSERVACAO);
    expect(texto).toContain(ALTERACAO);
    expect(texto).toContain('Apto com restrições');
    expect(texto).toContain('01/06/2027');
    expect(texto).toContain('Acidente de trabalho');
    expect(texto).toContain('Ex-fumante');
    expect(texto).toContain('128/82');
    expect(texto).toContain('Periódico');
    expect(texto).toContain('Operadora de máquinas');
    expect(texto).toContain('Limiares dentro da normalidade.');
    expect(texto).toContain('15 dB');
    expect(texto).toContain('Trabalho com eletricidade (NR-10)');

    const aindaLa = await c.um<{ clinical_history: string; finished_at: string | null }>(`
      select clinical_history, finished_at::text
        from public.medical_consultations
       where attendance_id = '${atendimentoId}'`);
    expect(aindaLa.clinical_history).toBe(HISTORIA);
    expect(aindaLa.finished_at).toBeTruthy();
  });

  it('finalizar um atendimento não mexe no histórico de outro do mesmo paciente', async () => {
    const { pacienteId, atendimentoId } = await preparar('Paciente dois atendimentos');
    const anterior = await c.um<{ id: string }>(`
      insert into public.attendances (tenant_id, patient_id, stage_code, origin_kind)
      values ('${c.tenant}', '${pacienteId}', 'finalizado', 'particular')
      returning id`);
    await c.db.exec(`
      insert into public.medical_consultations
        (tenant_id, attendance_id, patient_id, clinical_history, family_history, verdict, finished_at)
      values
        ('${c.tenant}', '${anterior.id}', '${pacienteId}',
         '${HISTORIA_ANTERIOR}', 'Pai com infarto aos 60.', 'apto', now())`);

    const fim = await c.como(medico, () =>
      saveConsultation(null, fichaCompleta(atendimentoId, { finalizar: 'sim' })),
    );
    expect(fim.ok ? null : fim.error).toBeNull();

    const velho = await c.um<{ clinical_history: string; family_history: string }>(`
      select clinical_history, family_history
        from public.medical_consultations
       where attendance_id = '${anterior.id}'`);
    expect(velho.clinical_history).toBe(HISTORIA_ANTERIOR);
    expect(velho.family_history).toBe('Pai com infarto aos 60.');

    const novo = await c.um<{ clinical_history: string }>(`
      select clinical_history from public.medical_consultations
       where attendance_id = '${atendimentoId}'`);
    expect(novo.clinical_history).toBe(HISTORIA);
  });
});
