'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { assertPermission } from '@/lib/auth';
import { audit, auditClinicalAccess } from '@/lib/audit';
import { liberarSala } from '@/modules/queue/consultorio-actions';
import { triageSchema } from '@/lib/validators';
import { montarGravacaoDaConsulta } from './gravacao-da-consulta';
import { gerarAso } from '@/modules/documents/aso';
import { generateAttendanceDocument } from '@/modules/documents/actions';
import { lancarRepasse } from '@/modules/finance/repasse-actions';
import { type ActionResult, fail, ok, toFriendlyError } from '@/lib/action-result';
import { sincronizarAgendamento } from '@/modules/queue/sync-appointment';
import { consultaSoConcluir, isOriginKind, REGRAS } from '@/modules/queue/origin-kind';
import { dinheiroDigitado } from '@/lib/dinheiro-digitado';
import { liberarSalaSeVazia } from '@/modules/queue/liberar-sala';

/**
 * Le um sinal vital digitado na triagem.
 *
 * Passou a usar `dinheiroDigitado` — que apesar do nome le qualquer numero
 * escrito por gente — porque "36,5" precisa valer.
 *
 * O `Number()` anterior devolvia NaN para virgula, e isso virava `null`: a
 * temperatura e o peso eram DESCARTADOS em silencio, com a tela dizendo
 * "Triagem salva.". Em navegador configurado em portugues o campo
 * `type=number` convertia a virgula sozinho e ninguem via o problema; em
 * maquina com Windows em ingles, nao.
 */
function num(value: FormDataEntryValue | null): number | null {
  const n = dinheiroDigitado(value);
  return n === null || Number.isNaN(n) ? null : n;
}

/**
 * Para onde o paciente vai quando a triagem e finalizada.
 *
 * O banco tem um gatilho que faz isto, e ele continua valendo. Aqui a
 * mesma decisao e tomada pela aplicacao, de proposito: em 21/09 a clinica
 * passou a manha com pacientes que nao saiam da triagem por mais que
 * clicassem em finalizar. Depender de uma unica engrenagem para uma coisa
 * que trava o atendimento inteiro nao se justifica.
 *
 * A regra e a mesma dos exames: fila se ha exame de sala por fazer, medico
 * se ha consulta marcada, pagamento se nao ha nem um nem outro.
 */
async function encaminharDepoisDaTriagem(
  ctx: { tenant: { id: string }; userId: string },
  attendanceId: string,
): Promise<string | null> {
  const supabase = await createClient();

  const [{ data: exames }, { data: atendimento }] = await Promise.all([
    supabase
      .from('patient_exams')
      .select('status, exam_types(code, ocupa_sala, respondido_pelo_medico)')
      .eq('tenant_id', ctx.tenant.id)
      .eq('attendance_id', attendanceId)
      .returns<
        {
          status: string;
          exam_types: {
            code: string;
            ocupa_sala: boolean;
            respondido_pelo_medico: boolean | null;
          } | null;
        }[]
      >(),
    supabase
      .from('attendances')
      .select('origin_kind')
      .eq('id', attendanceId)
      .eq('tenant_id', ctx.tenant.id)
      .maybeSingle<{ origin_kind: string | null }>(),
  ]);

  const ativos = ['pendente', 'em_fila', 'chamado', 'em_andamento'];
  const pendentes = (exames ?? []).filter((e) => ativos.includes(e.status));
  const naFila = pendentes.some((e) => e.exam_types?.ocupa_sala !== false);

  // Quem leva o paciente ao consultorio e o cadastro do exame, nao uma
  // lista escrita aqui.
  //
  // Esta linha dizia `code === 'CLINICO'` -- uma QUARTA copia da lista de
  // itens respondidos pelo medico, e a unica em TypeScript. Ela nunca
  // recebeu o psicossocial de 22/09 nem o Romberg de 29/09, e como esta
  // funcao grava a etapa DEPOIS do gatilho, ela sobrescrevia a decisao
  // correta do banco. Quem saia da triagem devendo so o psicossocial caia
  // no caixa sem passar pelo medico.
  const temItemDoMedico = pendentes.some((e) => e.exam_types?.respondido_pelo_medico === true);

  // Pericia, SISPER e ingresso vao ao medico com ou sem item marcado: a
  // avaliacao medica E o motivo da visita.
  //
  // "os pacientes que eu categorizo como sisper ao clicar em encaminhar
  //  para o medico vao direto para a aba pagamentos" -- Isabella, 24/09.
  // Aquilo foi corrigido no caminho da recepcao e no gatilho do banco; este
  // caminho -- o de quem passa PELA TRIAGEM -- continuava com a regra
  // antiga, e o SISPER passa pela triagem.
  const origem = atendimento?.origin_kind ?? 'particular';
  const procedenciaVaiAoMedico = isOriginKind(origem) && REGRAS[origem].afterTriage === 'medico';

  const etapa = naFila
    ? 'aguardando_exames'
    : temItemDoMedico || procedenciaVaiAoMedico
      ? 'aguardando_medico'
      : 'aguardando_pagamento';

  const { error } = await supabase
    .from('attendances')
    .update({
      stage_code: etapa,
      triage_finished_at: new Date().toISOString(),
      in_service: false,
      current_room_id: null,
      updated_by: ctx.userId,
    })
    .eq('id', attendanceId)
    .eq('tenant_id', ctx.tenant.id);
  if (error) return toFriendlyError(error);

  // A sala de triagem tem de voltar a ficar livre, senao a proxima chamada
  // encontra a sala ocupada por quem ja saiu.
  await supabase
    .from('rooms')
    .update({ status: 'disponivel', current_attendance_id: null })
    .eq('tenant_id', ctx.tenant.id)
    .eq('current_attendance_id', attendanceId);

  return null;
}

/** Cria ou atualiza a triagem do atendimento. */
export async function saveTriage(_prev: unknown, formData: FormData): Promise<ActionResult> {
  try {
    const ctx = await assertPermission('triagem.preencher');
    const parsed = triageSchema.safeParse({
      attendance_id: formData.get('attendance_id'),
      blood_pressure_systolic: num(formData.get('blood_pressure_systolic')),
      blood_pressure_diastolic: num(formData.get('blood_pressure_diastolic')),
      temperature_c: num(formData.get('temperature_c')),
      weight_kg: num(formData.get('weight_kg')),
      height_cm: num(formData.get('height_cm')),
      heart_rate: num(formData.get('heart_rate')),
      respiratory_rate: num(formData.get('respiratory_rate')),
      oxygen_saturation: num(formData.get('oxygen_saturation')),
      acuidade_od: formData.get('acuidade_od') ?? '',
      acuidade_oe: formData.get('acuidade_oe') ?? '',
      diabetes: formData.get('diabetes') === 'sim',
      hipertenso: formData.get('hipertenso') === 'sim',
      observations: formData.get('observations') ?? '',
    });
    if (!parsed.success) {
      return fail('Verifique os valores informados.', z.flattenError(parsed.error).fieldErrors);
    }

    const supabase = await createClient();
    const finish = formData.get('finalizar') === 'sim';

    const { data: attendance } = await supabase
      .from('attendances')
      .select('id, patient_id')
      .eq('id', parsed.data.attendance_id)
      .eq('tenant_id', ctx.tenant.id)
      .maybeSingle<{ id: string; patient_id: string }>();
    if (!attendance) return fail('Atendimento não encontrado.');

    const { data: existing } = await supabase
      .from('triages')
      .select('id')
      .eq('attendance_id', parsed.data.attendance_id)
      .maybeSingle<{ id: string }>();

    const agora = new Date().toISOString();

    // `finished_at` so e escrito quando se finaliza. Antes ele era zerado a
    // cada gravacao simples, e salvar uma correcao depois de concluir
    // desfazia a conclusao sem avisar ninguem.
    const payload = {
      ...parsed.data,
      tenant_id: ctx.tenant.id,
      patient_id: attendance.patient_id,
      professional_id: ctx.userId,
      updated_by: ctx.userId,
      ...(finish ? { finished_at: agora } : {}),
    };

    const { error } = existing
      ? await supabase.from('triages').update(payload).eq('id', existing.id)
      : await supabase
          .from('triages')
          .insert({ ...payload, created_by: ctx.userId, finished_at: finish ? agora : null });

    if (error) return fail(toFriendlyError(error));

    if (finish) {
      const erroEtapa = await encaminharDepoisDaTriagem(ctx, parsed.data.attendance_id);
      if (erroEtapa) return fail(erroEtapa);
    }

    await audit(ctx, {
      action: existing ? 'update' : 'create',
      entity: 'triages',
      entityId: existing?.id,
      patientId: attendance.patient_id,
      description: finish ? 'Triagem concluída' : 'Triagem registrada',
    });

    revalidatePath('/triagem');
    revalidatePath('/crm');
    return ok(undefined, finish ? 'Triagem concluída.' : 'Triagem salva.');
  } catch (error) {
    return fail(toFriendlyError(error));
  }
}

/** Cria ou atualiza a consulta medica. */
export async function saveConsultation(_prev: unknown, formData: FormData): Promise<ActionResult> {
  try {
    const ctx = await assertPermission('medico.atender');
    const supabase = await createClient();
    const finish = formData.get('finalizar') === 'sim';
    const attendanceId = String(formData.get('attendance_id') ?? '');

    const { data: attendance } = await supabase
      .from('attendances')
      .select('id, patient_id, current_room_id, procedure_code, origin_kind')
      .eq('id', attendanceId)
      .eq('tenant_id', ctx.tenant.id)
      .maybeSingle<{
        id: string;
        patient_id: string;
        current_room_id: string | null;
        procedure_code: string | null;
        origin_kind: string | null;
      }>();
    if (!attendance) return fail('Atendimento não encontrado.');

    // Pericia e SISPER: o medico so conclui. Decidido aqui, pela procedencia
    // gravada, e nao por um campo do formulario -- um campo escondido
    // mandado de outro jeito pularia o parecer de um paciente particular.
    const soConcluir = consultaSoConcluir(attendance.origin_kind);

    // A sala e lida agora, antes de qualquer gravacao. O gatilho
    // tg_consultation_progress sobrescreve attendances.current_room_id com o
    // room_id da consulta ao gravar, e limpa de vez ao finalizar: lendo
    // depois, a sala ficaria "ocupada" para sempre e o botao de chamar o
    // proximo nunca voltaria naquele consultorio.
    const salaDaConsulta = attendance.current_room_id;

    // A leitura vem ANTES de montar o que sera gravado: o merge dos blocos
    // precisa do jsonb que ja esta no banco para nao apagar chave antiga.
    const { data: existing, error: erroLeitura } = await supabase
      .from('medical_consultations')
      .select(
        'id, verdict, antecedentes_profissionais, antecedentes_pessoais, estilo_vida, exame_fisico, psicossocial',
      )
      .eq('attendance_id', attendanceId)
      .maybeSingle<{
        id: string;
        verdict: string | null;
        antecedentes_profissionais: Record<string, string> | null;
        antecedentes_pessoais: Record<string, string> | null;
        estilo_vida: Record<string, string> | null;
        exame_fisico: Record<string, string> | null;
        psicossocial: Record<string, string> | null;
      }>();
    if (erroLeitura) return fail(toFriendlyError(erroLeitura));

    const montado = montarGravacaoDaConsulta(formData, existing);
    if (!montado.ok) {
      return fail('Verifique os campos da consulta.', montado.fieldErrors);
    }

    if (finish && !montado.verdict && !soConcluir) {
      return fail('Informe a conclusão de aptidão antes de finalizar.');
    }

    const agoraConsulta = new Date().toISOString();

    // `finished_at` e `signed_at` so sao escritos ao finalizar. Antes eram
    // zerados a cada gravacao: o medico que assinasse a consulta e depois
    // corrigisse uma observacao desfazia a propria assinatura, e o paciente
    // voltava a ficar parado em "aguardando documentos".
    //
    // O payload nao espalha o schema inteiro. Coluna que este envio nao
    // trouxe fica de fora: o update substituiria o historico ja gravado
    // por null.
    const payload = {
      ...montado.colunas,
      tenant_id: ctx.tenant.id,
      patient_id: attendance.patient_id,
      doctor_id: ctx.userId,
      room_id: salaDaConsulta,
      updated_by: ctx.userId,
      ...(finish ? { finished_at: agoraConsulta, signed_at: agoraConsulta } : {}),
    };

    const { error } = existing
      ? await supabase.from('medical_consultations').update(payload).eq('id', existing.id)
      : await supabase.from('medical_consultations').insert({
          ...payload,
          created_by: ctx.userId,
          finished_at: finish ? agoraConsulta : null,
          signed_at: finish ? agoraConsulta : null,
        });

    if (error) return fail(toFriendlyError(error));

    // O gatilho do banco so avanca a etapa no UPDATE. Quando a consulta e
    // criada e finalizada no mesmo salvamento, roda apenas o gatilho de
    // INSERT — que marca 'em consulta' — e o paciente ficava travado ali.
    // Por isso a etapa e definida aqui, explicitamente.
    if (finish) {
      // O resultado E conferido.
      //
      // Se esta gravacao falhar, o que fica valendo e o que o gatilho
      // escreveu -- 'aguardando_documentos'. O paciente pula o caixa, a
      // tela de Documentos ja o lista para emissao, e a trava de
      // `liberarDocumentos` deixa de ser exercida. Falhar calado aqui
      // custa dinheiro.
      const { error: erroEtapa } = await supabase
        .from('attendances')
        .update({
          stage_code: 'aguardando_pagamento',
          consultation_finished_at: new Date().toISOString(),
          in_service: false,
          current_room_id: null,
          updated_by: ctx.userId,
        })
        .eq('id', attendanceId)
        .eq('tenant_id', ctx.tenant.id);
      if (erroEtapa) {
        return fail(
          'A consulta foi assinada, mas o paciente não seguiu para o pagamento: ' +
            `${toFriendlyError(erroEtapa)}. Mova-o pelo quadro antes de liberar os documentos.`,
        );
      }

      // Sem isso o consultorio seguia "ocupado" pelo paciente que ja saiu, e
      // o botao de chamar o proximo nunca voltava.
      if (salaDaConsulta) {
        await liberarSala(salaDaConsulta, ctx.tenant.id);
      }
    }

    // Ao finalizar, o A.S.O. sai sozinho: e o documento que a empresa espera.
    let avisoAso = '';
    if (finish && !soConcluir) {
      // Assina quem esta logado. A escolha saiu da tela em 22/09 — ninguem
      // assina documento medico no lugar de outro.
      const aso = await gerarAso(ctx, attendanceId, ctx.userId);
      avisoAso = aso.ok ? ' O A.S.O. foi gerado.' : ` (${aso.error})`;

      // A ficha clinica tambem sai aqui, pelo mesmo motivo do A.S.O.
      //
      // Ela e montada a partir da triagem e da consulta, e essas duas so
      // sao visiveis para quem tem `clinico.ver`. Quem encerra o
      // atendimento costuma ser a recepcao, que nao tem -- se a ficha
      // esperasse o kit de saida, sairia em branco (era o que acontecia) ou
      // nao sairia. Emitindo agora, o kit apenas a encontra pronta.
      const ficha = await generateAttendanceDocument(attendanceId, 'ficha_clinica');
      // Recusa por regra -- pericia, SISPER, empresa que so recebe A.S.O. --
      // nao e falha e nao vira aviso na tela do medico.
      if (!ficha.ok && !/não gera ficha|apenas o A\.S\.O\./i.test(ficha.error ?? '')) {
        avisoAso += ` (ficha clínica: ${ficha.error})`;
      }

      // O questionario psicossocial tem documento proprio desde 23/09 e nao
      // entra na ficha. Quem encerra o atendimento e a recepcao, que nao le
      // a consulta: se o documento esperasse o kit, as respostas ficavam
      // so no banco. Emite agora, junto com a ficha, quando houver resposta.
      const respostasPsico = (montado.colunas.psicossocial ?? {}) as Record<string, string>;
      const temPsico = Object.values(respostasPsico).some((v) => String(v ?? '').trim() !== '');
      if (temPsico) {
        const psico = await generateAttendanceDocument(attendanceId, 'avaliacao_psicossocial');
        if (!psico.ok) avisoAso += ` (avaliação psicossocial: ${psico.error})`;
      }
    }

    // O repasse do medico nasce do atendimento, nao de digitacao no
    // financeiro: o procedimento e o que a recepcao escolheu. Vale para todo
    // atendimento concluido, inclusive pericia e SISPER: o medico atendeu
    // do mesmo jeito.
    //
    // O resultado E lido. Descartar esta chamada foi o que manteve
    // invisivel, desde que o sistema existe, o fato de que NENHUM repasse
    // era lancado. A falha nao desfaz a consulta -- ela foi assinada de
    // verdade --, mas aparece no aviso, para alguem lancar o repasse a mao.
    if (finish) {
      const repasse = await lancarRepasse(ctx, attendanceId, attendance.procedure_code);
      if (!repasse.ok) {
        avisoAso += ` (o repasse do médico não foi lançado: ${repasse.error})`;
      }
    }

    await sincronizarAgendamento(ctx.tenant.id, attendanceId);

    await auditClinicalAccess(ctx, attendance.patient_id, 'consulta', existing?.id);
    await audit(ctx, {
      action: existing ? 'update' : 'create',
      entity: 'medical_consultations',
      entityId: existing?.id,
      patientId: attendance.patient_id,
      description: finish
        ? `Consulta finalizada (${montado.verdict ?? 'atendimento concluído'})`
        : 'Consulta em andamento',
    });

    revalidatePath('/medico');
    revalidatePath('/pagamentos');
    revalidatePath('/crm');
    return ok(
      undefined,
      finish
        ? soConcluir
          ? `Atendimento concluído.${avisoAso}`
          : `Consulta finalizada.${avisoAso} O paciente seguiu para o pagamento.`
        : 'Consulta salva.',
    );
  } catch (error) {
    return fail(toFriendlyError(error));
  }
}

/**
 * Registra resultado de um exame executado.
 *
 * `concluir` existe por causa da bancada da triagem. Nas salas do quadro de
 * Filas, concluir e um botao proprio: o exame foi chamado, esta em
 * andamento, e alguem decide quando terminou. Na bancada nao ha chamada nem
 * botao de concluir — acuidade, visao de cores, Romberg e fadiga sao
 * preenchidos ali e acabou.
 *
 * Ate 21/09 salvar a ficha da bancada nao mexia no status do exame. Ele
 * ficava 'pendente' para sempre, e desde 15/09 — quando as salas de triagem
 * sairam do quadro de Filas — nao havia sala nenhuma que pudesse chama-lo.
 * O paciente ficava parado com "exames 0/15" e nao ia para lugar nenhum.
 */
export async function saveExamResult(
  patientExamId: string,
  values: Record<string, string>,
  conclusion: string,
  isAltered: boolean,
  concluir = false,
): Promise<ActionResult> {
  try {
    const ctx = await assertPermission('exames.preencher');
    const supabase = await createClient();

    const { data: exam } = await supabase
      .from('patient_exams')
      .select('id, patient_id, attendance_id, room_id, status, started_at')
      .eq('id', patientExamId)
      .eq('tenant_id', ctx.tenant.id)
      .maybeSingle<{
        id: string;
        patient_id: string;
        attendance_id: string;
        room_id: string | null;
        status: string;
        started_at: string | null;
      }>();
    if (!exam) return fail('Exame não encontrado.');

    const { data: existing } = await supabase
      .from('exam_results')
      .select('id')
      .eq('patient_exam_id', patientExamId)
      .maybeSingle<{ id: string }>();

    const payload = {
      tenant_id: ctx.tenant.id,
      patient_exam_id: patientExamId,
      patient_id: exam.patient_id,
      professional_id: ctx.userId,
      values,
      conclusion,
      is_altered: isAltered,
      updated_by: ctx.userId,
    };

    const { error } = existing
      ? await supabase.from('exam_results').update(payload).eq('id', existing.id)
      : await supabase.from('exam_results').insert({ ...payload, created_by: ctx.userId });

    if (error) return fail(toFriendlyError(error));

    const agora = new Date().toISOString();
    const jaEncerrado = ['concluido', 'cancelado', 'nao_realizado'].includes(exam.status);

    if (concluir && !jaEncerrado) {
      const { error: erroStatus } = await supabase
        .from('patient_exams')
        .update({
          status: 'concluido',
          started_at: exam.started_at ?? agora,
          finished_at: agora,
          professional_id: ctx.userId,
          updated_by: ctx.userId,
        })
        .eq('id', patientExamId)
        .eq('tenant_id', ctx.tenant.id);
      if (erroStatus) return fail(toFriendlyError(erroStatus));

      // Concluir pela ficha tem de soltar a sala igual ao botao Concluir do
      // quadro. Este caminho nao soltava: quem terminasse o exame pela ficha
      // deixava a sala ocupada, e a proxima chamada era recusada com "esta
      // sala ja esta com um paciente".
      await liberarSalaSeVazia(ctx.tenant.id, exam.room_id, exam.attendance_id, patientExamId);
    }

    // Salvar a ficha ja coloca o exame em andamento.
    //
    // Quem digitou o resultado obviamente comecou o exame. Exigir um clique
    // em "Iniciar" ANTES de preencher fazia o examinador salvar a ficha, ver
    // "Resultado registrado." e o exame continuar parado em `chamado` — com o
    // botao de concluir nem aparecendo, porque ele so existe em
    // `em_andamento`. Quatro exames na sala viravam oito cliques em ordem
    // fixa, e o botao que parecia final nao fechava nada.
    if (!concluir && exam.status === 'chamado') {
      await supabase
        .from('patient_exams')
        .update({
          status: 'em_andamento',
          started_at: exam.started_at ?? agora,
          professional_id: ctx.userId,
          updated_by: ctx.userId,
        })
        .eq('id', patientExamId)
        .eq('tenant_id', ctx.tenant.id)
        .eq('status', 'chamado');
    }

    await audit(ctx, {
      action: existing ? 'update' : 'create',
      entity: 'exam_results',
      entityId: existing?.id,
      patientId: exam.patient_id,
      description: concluir ? 'Exame concluído na bancada' : 'Resultado de exame registrado',
    });

    revalidatePath('/filas');
    revalidatePath('/triagem');
    revalidatePath('/crm');
    return ok(undefined, concluir ? 'Exame concluído.' : 'Resultado registrado.');
  } catch (error) {
    return fail(toFriendlyError(error));
  }
}
