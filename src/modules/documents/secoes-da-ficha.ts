/**
 * O que a ficha clinica imprime, a partir do que foi gravado.
 *
 * Ate 17/12/2026 a ficha saia so com identificacao, triagem e as caixas de
 * selecao. Historia clinica, antecedentes familiares, diagnostico, conduta,
 * recomendacoes, observacoes, parecer, restricoes, validade e aptidoes
 * NR-35/NR-10 eram digitados pelo medico, gravados, e nao iam para o papel.
 * A clinica lia a ficha e via o historico sumir.
 *
 * A avaliacao psicossocial continua de fora, de proposito: em 23/09 a
 * clinica pediu documento proprio. Aqui o exame aparece na lista, com o
 * aviso de onde estao as respostas.
 */
import { formatDate } from '@/lib/format';
import { umDo } from '@/lib/embed';
import {
  BLOCOS_FICHA,
  linhasDoBloco,
  rotuloDeChave,
  sistemasAlterados,
  type RespostasBloco,
} from '@/modules/clinical/ficha-estrutura';
import { fichaDoExame, preenchidos } from '@/modules/clinical/fichas-de-exame';

export interface LinhaDeDocumento {
  label: string;
  value: string;
}

export interface SecaoDeDocumento {
  title: string;
  lines: LinhaDeDocumento[];
}

/** Como a clinica chama o tipo de exame no papel. */
export const TIPO_DE_ATENDIMENTO: Record<string, string> = {
  admissional: 'Admissional',
  periodico: 'Periódico',
  demissional: 'Demissional',
  mudanca_funcao: 'Mudança de função',
  retorno_trabalho: 'Retorno ao trabalho',
  consulta: 'Consulta',
  outro: 'Outro',
};

/**
 * Rotulo do tipo de exame.
 *
 * Sem agendamento, a ficha continua dizendo "Ocupacional" — era o texto do
 * papel quando a recepcao nao escolhia o tipo. Codigo desconhecido sai como
 * foi gravado, em vez de ser rotulado de ocupacional por engano.
 */
export function rotuloDoTipoDeExame(kind: string | null | undefined): string {
  if (!kind) return 'Ocupacional';
  return TIPO_DE_ATENDIMENTO[kind] ?? kind;
}

export const ROTULO_DE_APTIDAO: Record<string, string> = {
  apto: 'Apto',
  apto_com_restricoes: 'Apto com restrições',
  inapto: 'Inapto',
  inconclusivo: 'Inconclusivo',
};

/**
 * Relato livre do medico. A ordem e a da tela; os que sairam da tela em
 * 26/10 continuam aqui para o papel nao perder o que ja foi gravado.
 */
export const RELATO_DO_MEDICO = [
  { coluna: 'clinical_history', rotulo: 'História clínica', grupo: 'historia' },
  { coluna: 'family_history', rotulo: 'Antecedentes familiares', grupo: 'historia' },
  { coluna: 'chief_complaint', rotulo: 'Queixa principal', grupo: 'historia' },
  { coluna: 'anamnesis', rotulo: 'Anamnese', grupo: 'historia' },
  { coluna: 'personal_history', rotulo: 'Antecedentes pessoais (relato)', grupo: 'historia' },
  { coluna: 'medications', rotulo: 'Medicações em uso', grupo: 'historia' },
  { coluna: 'allergies', rotulo: 'Alergias (relato)', grupo: 'historia' },
  { coluna: 'diagnosis', rotulo: 'Diagnóstico', grupo: 'conduta' },
  { coluna: 'conduct', rotulo: 'Conduta', grupo: 'conduta' },
  { coluna: 'recommendations', rotulo: 'Recomendações', grupo: 'conduta' },
  { coluna: 'conclusion', rotulo: 'Conclusão', grupo: 'conduta' },
] as const;

export type ColunaDeRelato = (typeof RELATO_DO_MEDICO)[number]['coluna'];

export interface ConsultaParaFicha {
  verdict?: string | null;
  valid_until?: string | null;
  restrictions?: string | null;
  observations?: string | null;
  apto_altura?: boolean | null;
  apto_eletricidade?: boolean | null;
  physical_exam?: string | null;
  alteracoes_exame_fisico?: string | null;
  antecedentes_profissionais?: RespostasBloco | null;
  antecedentes_pessoais?: RespostasBloco | null;
  estilo_vida?: RespostasBloco | null;
  exame_fisico?: RespostasBloco | null;
  clinical_history?: string | null;
  family_history?: string | null;
  chief_complaint?: string | null;
  anamnesis?: string | null;
  personal_history?: string | null;
  medications?: string | null;
  allergies?: string | null;
  diagnosis?: string | null;
  conduct?: string | null;
  recommendations?: string | null;
  conclusion?: string | null;
}

export interface ResultadoDeExame {
  conclusion?: string | null;
  is_altered?: boolean | null;
  values?: Record<string, unknown> | null;
}

export interface ExameParaFicha {
  status: string;
  not_performed_reason?: string | null;
  exam_types?:
    { name: string; code?: string | null } | { name: string; code?: string | null }[] | null;
  exam_results?: ResultadoDeExame | ResultadoDeExame[] | null;
}

const STATUS_EXAME: Record<string, string> = {
  pendente: 'pendente',
  em_fila: 'na fila',
  chamado: 'chamado',
  em_andamento: 'em andamento',
  concluido: 'concluído',
  nao_realizado: 'não realizado',
  cancelado: 'cancelado',
};

function texto(valor: unknown): string | null {
  if (valor === null || valor === undefined) return null;
  const s = String(valor).trim();
  return s === '' ? null : s;
}

function valorLegivel(valor: unknown): string | null {
  if (typeof valor === 'string') return texto(valor);
  if (typeof valor === 'number' && Number.isFinite(valor)) return String(valor);
  if (typeof valor === 'boolean') return valor ? 'sim' : 'não';
  return null;
}

function secao(title: string, lines: LinhaDeDocumento[]): SecaoDeDocumento | null {
  return lines.length > 0 ? { title, lines } : null;
}

/** O que a triagem mediu. So sai o que foi preenchido. */
export function medidasDaTriagem(t: Record<string, unknown>): LinhaDeDocumento[] {
  const ler = (chave: string) => texto(t[chave]);
  const linhas: LinhaDeDocumento[] = [];
  const por = (label: string, valor: string | null, unidade = '') => {
    if (valor) linhas.push({ label, value: `${valor}${unidade}` });
  };

  const sis = ler('blood_pressure_systolic');
  const dia = ler('blood_pressure_diastolic');
  if (sis || dia) por('Pressão arterial', `${sis ?? '—'}/${dia ?? '—'}`, ' mmHg');

  por('Peso', ler('weight_kg'), ' kg');
  por('Altura', ler('height_cm'), ' cm');
  por('IMC', ler('bmi'));
  por('Frequência cardíaca', ler('heart_rate'), ' bpm');
  por('Frequência respiratória', ler('respiratory_rate'), ' irpm');
  por('Saturação', ler('oxygen_saturation'), '%');
  por('Temperatura', ler('temperature_c'), ' °C');
  por('Glicemia', ler('glucose'), ' mg/dL');
  por('Acuidade O.D.', ler('acuidade_od'));
  por('Acuidade O.E.', ler('acuidade_oe'));

  if (t.diabetes !== null && t.diabetes !== undefined) {
    linhas.push({ label: 'Diabetes', value: t.diabetes ? 'sim' : 'não' });
  }
  if (t.hipertenso !== null && t.hipertenso !== undefined) {
    linhas.push({ label: 'Hipertenso', value: t.hipertenso ? 'sim' : 'não' });
  }

  por('Sintomas', ler('symptoms'));
  por('Anotações iniciais', ler('initial_notes'));
  por('Alertas', ler('alerts'));
  por('Restrições', ler('restrictions'));
  por('Observações', ler('observations'));

  return linhas;
}

function linhasDoRelato(
  consulta: ConsultaParaFicha,
  grupo: 'historia' | 'conduta',
): LinhaDeDocumento[] {
  const linhas: LinhaDeDocumento[] = [];
  for (const campo of RELATO_DO_MEDICO) {
    if (campo.grupo !== grupo) continue;
    const valor = texto(consulta[campo.coluna]);
    if (valor) linhas.push({ label: campo.rotulo, value: valor });
  }
  return linhas;
}

function linhasDosExames(exames: ExameParaFicha[]): LinhaDeDocumento[] {
  const linhas: LinhaDeDocumento[] = [];
  for (const exame of exames) {
    const tipo = umDo(exame.exam_types);
    const codigo = tipo?.code ?? '';
    if (codigo === 'CLINICO') continue;
    if (exame.status === 'cancelado') continue;

    const nome = tipo?.name ?? 'Exame';
    const resultado = umDo(exame.exam_results);
    const status = STATUS_EXAME[exame.status] ?? exame.status;
    const alterado = resultado?.is_altered ? ' · alterado' : '';
    const motivo =
      exame.status === 'nao_realizado' && texto(exame.not_performed_reason)
        ? ` — ${texto(exame.not_performed_reason)}`
        : '';
    linhas.push({ label: nome, value: `${status}${alterado}${motivo}` });

    if (codigo === 'PSICO') {
      linhas.push({
        label: `${nome} — questionário`,
        value: 'respostas no documento de avaliação psicossocial',
      });
    }

    const conclusao = texto(resultado?.conclusion);
    if (conclusao) linhas.push({ label: `${nome} — conclusão`, value: conclusao });

    const valores = (resultado?.values ?? {}) as Record<string, unknown>;
    const ficha = fichaDoExame(codigo);
    const conhecidas = new Set((ficha?.campos ?? []).map((c) => c.chave));
    if (ficha) {
      for (const item of preenchidos(ficha, valores)) {
        linhas.push({ label: `${nome} — ${item.rotulo}`, value: item.valor });
      }
    }
    for (const [chave, valor] of Object.entries(valores)) {
      if (conhecidas.has(chave)) continue;
      const legivel = valorLegivel(valor);
      if (legivel) linhas.push({ label: `${nome} — ${rotuloDeChave(chave)}`, value: legivel });
    }
  }
  return linhas;
}

function secaoConclusao(consulta: ConsultaParaFicha): SecaoDeDocumento | null {
  const linhas: LinhaDeDocumento[] = [];
  const parecer = texto(consulta.verdict);
  if (parecer) {
    linhas.push({ label: 'Aptidão', value: ROTULO_DE_APTIDAO[parecer] ?? parecer });
  }
  const validade = texto(consulta.valid_until);
  if (validade) linhas.push({ label: 'Validade', value: formatDate(validade) });

  if (parecer || consulta.apto_altura || consulta.apto_eletricidade) {
    linhas.push({
      label: 'Trabalho em altura (NR-35)',
      value: consulta.apto_altura ? 'sim' : 'não',
    });
    linhas.push({
      label: 'Trabalho com eletricidade (NR-10)',
      value: consulta.apto_eletricidade ? 'sim' : 'não',
    });
  }

  const restricoes = texto(consulta.restrictions);
  if (restricoes) linhas.push({ label: 'Restrições', value: restricoes });
  const observacoes = texto(consulta.observations);
  if (observacoes) linhas.push({ label: 'Observações', value: observacoes });

  return secao('Conclusão da consulta', linhas);
}

/**
 * Secoes clinicas da ficha: triagem, relato, blocos, exames e parecer.
 *
 * Identificacao do paciente e horarios do atendimento ficam em quem chama,
 * porque nao nascem da consulta.
 */
export function secoesDaFichaClinica(entrada: {
  consulta?: ConsultaParaFicha | null;
  triagem?: Record<string, unknown> | null;
  exames?: ExameParaFicha[] | null;
}): SecaoDeDocumento[] {
  const consulta = entrada.consulta ?? null;
  const triagem = entrada.triagem ?? null;
  const medidas = triagem ? medidasDaTriagem(triagem) : [];
  const secoes: SecaoDeDocumento[] = [
    {
      title: 'Triagem',
      lines:
        medidas.length > 0
          ? medidas
          : [{ label: 'Situação', value: 'sem triagem registrada neste atendimento' }],
    },
  ];

  if (!consulta) {
    const exames = linhasDosExames(entrada.exames ?? []);
    const secaoExames = secao('Exames complementares', exames);
    if (secaoExames) secoes.push(secaoExames);
    return secoes;
  }

  const historia = secao('História clínica', linhasDoRelato(consulta, 'historia'));
  if (historia) secoes.push(historia);

  for (const bloco of BLOCOS_FICHA) {
    const respostas = linhasDoBloco(
      bloco,
      consulta[
        bloco.chave as
          'antecedentes_profissionais' | 'antecedentes_pessoais' | 'estilo_vida' | 'exame_fisico'
      ],
    );
    const montada = secao(
      bloco.titulo,
      respostas.map((r) => ({ label: r.rotulo, value: r.valor })),
    );
    if (montada) secoes.push(montada);
  }

  const exameFisico = (consulta.exame_fisico ?? {}) as RespostasBloco;
  const alterados = sistemasAlterados(exameFisico);
  const descricao = texto(consulta.alteracoes_exame_fisico);
  const textoLivre = texto(consulta.physical_exam);
  const linhasAlteracao: LinhaDeDocumento[] = [];
  if (alterados.length > 0) {
    linhasAlteracao.push({ label: 'Sistemas alterados', value: alterados.join(', ') });
  }
  if (descricao) linhasAlteracao.push({ label: 'Descrição', value: descricao });
  if (textoLivre) linhasAlteracao.push({ label: 'Exame físico (relato)', value: textoLivre });
  const alteracao = secao('Alterações do exame físico', linhasAlteracao);
  if (alteracao) secoes.push(alteracao);

  const complementares = secao('Exames complementares', linhasDosExames(entrada.exames ?? []));
  if (complementares) secoes.push(complementares);

  const conduta = secao('Diagnóstico e conduta', linhasDoRelato(consulta, 'conduta'));
  if (conduta) secoes.push(conduta);

  const conclusao = secaoConclusao(consulta);
  if (conclusao) secoes.push(conclusao);

  return secoes;
}
