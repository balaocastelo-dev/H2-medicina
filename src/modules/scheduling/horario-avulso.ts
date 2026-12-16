import { horarioLocalParaISO } from '@/lib/format';

/**
 * Instante que o agendamento avulso grava.
 *
 * O campo `datetime-local` manda "2026-12-17T00:30", sem fuso. Esta funcao
 * fica fora da server action para o teste poder provar, sem banco, que o
 * dia e a hora escolhidos sao os que a agenda mostra.
 *
 * `new Date` nesse texto usa o fuso de quem interpreta. Na Vercel isso e
 * UTC: 00:30 gravava 00:30Z, que em Sao Paulo e 21:30 do dia anterior.
 * O horario digitado e sempre o da clinica.
 */
export function instanteDoAgendamentoAvulso(valor: string): string {
  return horarioLocalParaISO(valor);
}
