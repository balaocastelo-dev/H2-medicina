import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildDocumentPdf } from '@/modules/documents/pdf';
import {
  RELATO_DO_MEDICO,
  rotuloDoTipoDeExame,
  secoesDaFichaClinica,
  type ConsultaParaFicha,
} from '@/modules/documents/secoes-da-ficha';
import { BLOCOS_FICHA } from '@/modules/clinical/ficha-estrutura';
import { textoDoPdf } from '../integration/texto-do-pdf';

function textoDas(secoes: { title?: string; lines: { label?: string; value: string }[] }[]) {
  return secoes
    .flatMap((s) => [s.title ?? '', ...s.lines.map((l) => `${l.label ?? ''} ${l.value}`)])
    .join('\n');
}

const CONSULTA: ConsultaParaFicha = {
  clinical_history: 'Hipertensão controlada desde 2018, cirurgia de joelho.',
  family_history: 'Mãe diabética.',
  chief_complaint: 'Dor lombar ao fim do turno.',
  anamnesis: 'Início há três meses.',
  personal_history: 'Apendicectomia em 2004.',
  medications: 'Losartana 50 mg.',
  allergies: 'Dipirona.',
  diagnosis: 'Lombalgia mecânica.',
  conduct: 'Analgésico se dor.',
  recommendations: 'Evitar carga acima de 15 kg.',
  conclusion: 'Quadro estável para a função.',
  physical_exam: 'Coluna dolorosa à palpação.',
  alteracoes_exame_fisico: 'Contratura paravertebral à direita.',
  verdict: 'apto_com_restricoes',
  valid_until: '2027-06-01',
  restrictions: 'Sem trabalho em altura neste ciclo.',
  observations: 'Paciente colaborativo.',
  apto_altura: false,
  apto_eletricidade: true,
  antecedentes_profissionais: {
    acidente_trabalho: 'sim',
    exposicao_antiga: 'benzeno em 2010',
  },
  antecedentes_pessoais: { cirurgias: 'sim', alergias: 'não' },
  estilo_vida: { tabagismo: 'Ex-fumante', alcool: 'Não' },
  exame_fisico: { coluna: 'alterado', abdome: 'normal' },
};

describe('a ficha clínica imprime tudo o que o médico preencheu', () => {
  const secoes = secoesDaFichaClinica({
    consulta: CONSULTA,
    triagem: {
      blood_pressure_systolic: 128,
      blood_pressure_diastolic: 82,
      weight_kg: 74.5,
      height_cm: 168,
      heart_rate: 72,
      temperature_c: 36.4,
      oxygen_saturation: 98,
      acuidade_od: '20/20',
      acuidade_oe: '20/25',
      diabetes: false,
      hipertenso: true,
      symptoms: 'Cefaleia ocasional.',
      initial_notes: 'Veio em jejum.',
      observations: 'Sem queixa aguda na entrada.',
    },
    exames: [
      {
        status: 'concluido',
        exam_types: { name: 'Consulta clínica ocupacional', code: 'CLINICO' },
        exam_results: { conclusion: 'não deve sair como exame complementar', is_altered: false },
      },
      {
        status: 'concluido',
        exam_types: { name: 'Audiometria', code: 'AUDIO' },
        exam_results: {
          conclusion: 'Limiares dentro da normalidade.',
          is_altered: false,
          values: { od_1000: '15', calibracao_antiga: '2019' },
        },
      },
      {
        status: 'concluido',
        exam_types: { name: 'Avaliação psicossocial', code: 'PSICO' },
        exam_results: { conclusion: null, is_altered: false, values: {} },
      },
      {
        status: 'cancelado',
        exam_types: { name: 'Exame cancelado', code: 'ECG' },
        exam_results: { conclusion: 'este texto não pode sair', is_altered: false },
      },
      {
        status: 'nao_realizado',
        not_performed_reason: 'Paciente recusou.',
        exam_types: { name: 'Espirometria', code: 'ESPIRO' },
      },
    ],
  });
  const texto = textoDas(secoes);

  it('imprime cada campo de relato com o rótulo em português', () => {
    for (const campo of RELATO_DO_MEDICO) {
      const valor = CONSULTA[campo.coluna];
      expect(texto, campo.rotulo).toContain(campo.rotulo);
      expect(texto, String(valor)).toContain(String(valor));
    }
  });

  it('imprime cada bloco marcado, inclusive resposta de chave antiga', () => {
    expect(texto).toContain('Acidente de trabalho');
    expect(texto).toContain('sim');
    expect(texto).toContain('Exposicao antiga');
    expect(texto).toContain('benzeno em 2010');
    expect(texto).toContain('Cirurgias');
    expect(texto).toContain('Tabagismo');
    expect(texto).toContain('Ex-fumante');
    expect(texto).toContain('Coluna');
    expect(texto).toContain('alterado');
    expect(texto).toContain('Sistemas alterados');
    expect(texto).toContain('Contratura paravertebral à direita.');
    expect(texto).toContain('Exame físico (relato)');
    expect(texto).toContain('Coluna dolorosa à palpação.');
  });

  it('imprime parecer, validade, restrições, observações e as NRs', () => {
    expect(texto).toContain('Aptidão');
    expect(texto).toContain('Apto com restrições');
    expect(texto).toContain('Validade');
    expect(texto).toContain('01/06/2027');
    expect(texto).toContain('Sem trabalho em altura neste ciclo.');
    expect(texto).toContain('Paciente colaborativo.');
    expect(texto).toContain('Trabalho em altura (NR-35)');
    expect(texto).toContain('Trabalho com eletricidade (NR-10)');
    expect(texto).toMatch(/Trabalho com eletricidade \(NR-10\)\s+sim/);
  });

  it('imprime a triagem, inclusive sintoma antigo', () => {
    expect(texto).toContain('128/82 mmHg');
    expect(texto).toContain('74.5 kg');
    expect(texto).toContain('Cefaleia ocasional.');
    expect(texto).toContain('Veio em jejum.');
    expect(texto).toContain('Hipertenso');
    expect(texto).toContain('20/25');
  });

  it('imprime o exame complementar com conclusão e valor, e não o que foi cancelado', () => {
    expect(texto).toContain('Audiometria');
    expect(texto).toContain('Limiares dentro da normalidade.');
    expect(texto).toContain('15 dB');
    expect(texto).toContain('Calibracao antiga');
    expect(texto).toContain('2019');
    expect(texto).toContain('Paciente recusou.');
    expect(texto).not.toContain('não deve sair como exame complementar');
    expect(texto).not.toContain('este texto não pode sair');
    expect(texto).not.toContain('Exame cancelado');
  });

  it('não mistura o questionário psicossocial na ficha clínica', () => {
    expect(texto).toContain('respostas no documento de avaliação psicossocial');
    expect(secoes.map((s) => s.title)).not.toContain('Avaliação de fatores de risco psicossocial');
  });

  it('sem triagem diz isso, e sem consulta ainda lista o exame', () => {
    const vazio = secoesDaFichaClinica({
      triagem: null,
      exames: [
        {
          status: 'pendente',
          exam_types: { name: 'Raio X', code: 'RAIOX' },
        },
      ],
    });
    const t = textoDas(vazio);
    expect(t).toContain('sem triagem registrada neste atendimento');
    expect(t).toContain('Raio X');
    expect(t).toContain('pendente');
    expect(t).not.toContain('História clínica');
  });

  it('campo vazio não vira linha em branco', () => {
    const soHistoria = secoesDaFichaClinica({
      consulta: { clinical_history: 'Só a história.' },
    });
    const t = textoDas(soHistoria);
    expect(t).toContain('Só a história.');
    expect(t).not.toContain('Diagnóstico');
    expect(t).not.toContain('Aptidão');
    expect(t).not.toContain('undefined');
    expect(t).not.toContain('null');
  });

  it.each([
    ['periodico', 'Periódico'],
    ['demissional', 'Demissional'],
    ['mudanca_funcao', 'Mudança de função'],
    ['retorno_trabalho', 'Retorno ao trabalho'],
    ['admissional', 'Admissional'],
    ['consulta', 'Consulta'],
    ['outro', 'Outro'],
    ['', 'Ocupacional'],
    [null, 'Ocupacional'],
    ['avulso_interno', 'avulso_interno'],
  ] as const)('tipo %s sai como %s', (kind, rotulo) => {
    expect(rotuloDoTipoDeExame(kind)).toBe(rotulo);
  });
});

describe('o PDF da ficha não corta o histórico', () => {
  it('um relato longo sai inteiro no arquivo', async () => {
    const miolo = 'Paciente relata dor lombar ao levantar peso. ';
    const historia = `${miolo.repeat(40)}FIM-DO-HISTORICO-123`;
    const secoes = secoesDaFichaClinica({
      consulta: {
        ...CONSULTA,
        clinical_history: historia,
      },
      triagem: { blood_pressure_systolic: 120, blood_pressure_diastolic: 80 },
    });

    const pdf = await buildDocumentPdf({
      brand: {
        systemName: 'H2 Medicina',
        legalName: 'Clínica H2',
        document: null,
        address: null,
        contact: null,
        headerText: null,
        footerText: null,
        primaryColor: '#0F766E',
      },
      title: 'Ficha clínica',
      sections: secoes,
    });

    const texto = textoDoPdf(pdf);
    expect(texto).toContain('História clínica');
    expect(texto).toContain('Paciente relata dor lombar ao levantar peso.');
    expect(texto).toContain('FIM-DO-HISTORICO-123');
    expect(texto).toContain('Mãe diabética.');
    expect(texto).toContain('Apto com restrições');
    expect(texto).toContain('benzeno em 2010');
    expect(historia.length).toBeGreaterThan(1500);
  });
});

describe('o formulário e a ficha falam dos mesmos campos', () => {
  it('cada campo digitado na consulta tem rótulo na ficha', () => {
    const fonte = [
      readFileSync(join(process.cwd(), 'src/modules/clinical/consultation-form.tsx'), 'utf8'),
      readFileSync(join(process.cwd(), 'src/modules/clinical/ficha-blocos.tsx'), 'utf8'),
    ].join('\n');
    const campos = new Set(
      [...fonte.matchAll(/campo\('([a-z_]+)'\)/g)].map((m) => m[1]).filter((c): c is string => !!c),
    );
    const impressos = new Set<string>([
      ...RELATO_DO_MEDICO.map((c) => c.coluna),
      'verdict',
      'valid_until',
      'restrictions',
      'observations',
    ]);
    for (const campo of campos) {
      expect(impressos.has(campo), `${campo} é digitado e não sai na ficha`).toBe(true);
    }
    expect(fonte).toContain('name="alteracoes_exame_fisico"');
    expect(BLOCOS_FICHA.map((b) => b.chave)).toEqual([
      'antecedentes_profissionais',
      'antecedentes_pessoais',
      'estilo_vida',
      'exame_fisico',
    ]);
  });
});
