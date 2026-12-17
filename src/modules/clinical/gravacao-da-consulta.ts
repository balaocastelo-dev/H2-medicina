/**
 * O que de fato vai para `medical_consultations`.
 *
 * O update do PostgREST troca a coluna inteira pelo valor enviado. Mandar
 * `null` num campo que o formulario nao trouxe apaga o que o medico ja
 * tinha digitado — e o Zod, quando o campo vem vazio ou quando o codigo
 * completa a ausencia com `null` (era o caso de `valid_until`), inclui a
 * chave. Por isso a gravacao so escreve coluna que este envio trouxe.
 *
 * Os blocos jsonb guardam varias respostas na mesma coluna. Cada pergunta
 * so e trocada se este envio a trouxe: ausente fica como estava, vazia foi
 * desmarcada. Chave que a ficha de hoje nao pergunta mais tambem fica.
 */
import { z } from 'zod';
import { consultationSchema } from '@/lib/validators';
import { BLOCO_PSICOSSOCIAL, BLOCOS_FICHA, type RespostasBloco } from './ficha-estrutura';

/** Texto livre da consulta. So entra na gravacao se o formulario trouxe a chave. */
export const CAMPOS_DE_TEXTO = [
  'chief_complaint',
  'anamnesis',
  'clinical_history',
  'personal_history',
  'family_history',
  'medications',
  'allergies',
  'physical_exam',
  'diagnosis',
  'conclusion',
  'conduct',
  'recommendations',
  'restrictions',
  'observations',
] as const;

export type CampoDeTexto = (typeof CAMPOS_DE_TEXTO)[number];

const BLOCOS = [...BLOCOS_FICHA, BLOCO_PSICOSSOCIAL];

export interface ConsultaJaGravada {
  verdict?: string | null;
  antecedentes_profissionais?: Record<string, string> | null;
  antecedentes_pessoais?: Record<string, string> | null;
  estilo_vida?: Record<string, string> | null;
  exame_fisico?: Record<string, string> | null;
  psicossocial?: Record<string, string> | null;
}

export interface GravacaoDaConsulta {
  ok: true;
  /** Colunas a escrever. O que nao esta aqui nao e tocado. */
  colunas: Record<string, unknown>;
  /**
   * Parecer que vale para decidir se a consulta pode ser assinada.
   * Se este envio nao trouxe o campo, fica o que ja estava gravado.
   */
  verdict: string | null;
}

/**
 * Caixa de aptidao.
 *
 * A tela manda um oculto `off` e, se marcada, tambem `on`. Ausencia da
 * chave significa que este envio nao e o formulario da consulta — nao se
 * grava false por cima de um sim ja salvo.
 */
function caixaMarcada(formData: FormData, nome: string): boolean | undefined {
  if (!formData.has(nome)) return undefined;
  const valores = formData.getAll(nome).map((v) => String(v));
  return valores.includes('on') || valores.includes('true');
}

export function montarGravacaoDaConsulta(
  formData: FormData,
  existente?: ConsultaJaGravada | null,
): GravacaoDaConsulta | { ok: false; fieldErrors: Record<string, string[]> } {
  const raw = Object.fromEntries(formData.entries());
  const altura = caixaMarcada(formData, 'apto_altura');
  const eletricidade = caixaMarcada(formData, 'apto_eletricidade');

  const parsed = consultationSchema.safeParse({
    ...raw,
    verdict: raw.verdict || null,
    valid_until: raw.valid_until || null,
    apto_altura: altura ?? false,
    apto_eletricidade: eletricidade ?? false,
  });
  if (!parsed.success) {
    const fieldErrors: Record<string, string[]> = {};
    for (const [chave, mensagens] of Object.entries(z.flattenError(parsed.error).fieldErrors)) {
      if (mensagens?.length) fieldErrors[chave] = mensagens;
    }
    return { ok: false, fieldErrors };
  }

  const colunas: Record<string, unknown> = {
    attendance_id: parsed.data.attendance_id,
  };

  if (formData.has('verdict')) colunas.verdict = parsed.data.verdict ?? null;
  if (formData.has('valid_until')) colunas.valid_until = parsed.data.valid_until ?? null;
  if (altura !== undefined) colunas.apto_altura = altura;
  if (eletricidade !== undefined) colunas.apto_eletricidade = eletricidade;

  for (const campo of CAMPOS_DE_TEXTO) {
    if (!formData.has(campo)) continue;
    colunas[campo] = parsed.data[campo] ?? null;
  }

  // Cada pergunta e uma coluna logica dentro do jsonb. So se troca a
  // resposta que este envio trouxe: campo ausente fica como estava, campo
  // vazio foi desmarcado de proposito. Chave que a ficha atual nao pergunta
  // mais tambem fica — senao o proximo clique em salvar apaga historia.
  for (const bloco of BLOCOS) {
    const apareceu = bloco.campos.some((c) => formData.has(`${bloco.chave}.${c.chave}`));
    if (!apareceu) continue;

    const conhecidas = new Set(bloco.campos.map((c) => c.chave));
    const anterior = (existente?.[bloco.chave] ?? {}) as Record<string, string>;
    const saida: RespostasBloco = {};

    for (const [chave, valor] of Object.entries(anterior)) {
      if (conhecidas.has(chave)) continue;
      const texto = String(valor ?? '').trim();
      if (texto) saida[chave] = texto;
    }

    for (const campo of bloco.campos) {
      const nome = `${bloco.chave}.${campo.chave}`;
      if (!formData.has(nome)) {
        const antigo = String(anterior[campo.chave] ?? '').trim();
        if (antigo) saida[campo.chave] = antigo;
        continue;
      }
      const valor = formData.get(nome);
      if (typeof valor === 'string' && valor.trim() !== '') saida[campo.chave] = valor.trim();
    }

    colunas[bloco.chave] = saida;
  }

  if (formData.has('alteracoes_exame_fisico')) {
    const texto = formData.get('alteracoes_exame_fisico');
    colunas.alteracoes_exame_fisico =
      typeof texto === 'string' && texto.trim() !== '' ? texto.trim() : null;
  }

  const verdict = formData.has('verdict')
    ? (parsed.data.verdict ?? null)
    : (existente?.verdict ?? null);

  return { ok: true, colunas, verdict };
}
