/**
 * O agendamento avulso, pela action que a tela chama, num Postgres real.
 *
 * O formulario manda o datetime-local sem fuso. A coluna `scheduled_date`
 * e gerada com `scheduled_at at time zone 'America/Sao_Paulo'`, e a lista
 * do dia filtra por ela. Se o instante gravado estiver errado, o paciente
 * aparece no dia errado e no horario errado.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { diaEmSaoPaulo, formatTime } from '@/lib/format';
import { agendarExamesAvulso } from '@/modules/scheduling/avulso-actions';
import { montarClinica, type Clinica, type Pessoa } from './clinica';

let c: Clinica;
let recepcao: Pessoa;
let empresa = '';
let exame = '';

beforeAll(async () => {
  c = await montarClinica();
  recepcao = await c.criarPessoa('Recepção fictícia', 'recepcao-avulso@teste.local', 'atendimento');
  empresa = (
    await c.um<{ id: string }>(`
      insert into public.companies (tenant_id, legal_name, trade_name)
      values ('${c.tenant}', 'Empresa Ficticia do Teste Avulso Ltda', 'Ficticia Avulso')
      returning id
    `)
  ).id;
  exame = (
    await c.um<{ id: string }>(`
      select id from public.exam_types
       where tenant_id = '${c.tenant}' and code = 'CLINICO'
    `)
  ).id;
}, 300_000);

afterAll(async () => {
  await c?.fechar();
});

async function agendar(nome: string, quando: string): Promise<void> {
  const r = await c.como(recepcao, () =>
    agendarExamesAvulso({
      company_id: empresa,
      scheduled_at: quando,
      exam_type_ids: [exame],
      funcionarios: [{ full_name: nome }],
    }),
  );
  if (!r.ok) throw new Error(r.error);
  expect(r.data?.ignorados ?? []).toEqual([]);
  expect(r.data?.criados).toHaveLength(1);
}

async function gravado(nome: string): Promise<{
  scheduled_at: string;
  scheduled_date: string;
  dia: string;
  hora: string;
}> {
  return c.um(`
    select a.scheduled_at::text as scheduled_at,
           a.scheduled_date::text as scheduled_date,
           to_char(a.scheduled_at at time zone 'America/Sao_Paulo', 'YYYY-MM-DD') as dia,
           to_char(a.scheduled_at at time zone 'America/Sao_Paulo', 'HH24:MI') as hora
      from public.appointments a
      join public.patients p on p.id = a.patient_id
     where p.full_name = '${nome}'
       and a.deleted_at is null
  `);
}

describe('agendamento avulso grava e mostra o dia e a hora escolhidos', () => {
  it('08:00 fica 08:00 no mesmo dia da agenda', async () => {
    const nome = 'Carlos Ficticio Expediente';
    await agendar(nome, '2026-12-17T08:00');
    const row = await gravado(nome);
    expect(new Date(row.scheduled_at).toISOString()).toBe('2026-12-17T11:00:00.000Z');
    expect(row.scheduled_date).toBe('2026-12-17');
    expect(row.dia).toBe('2026-12-17');
    expect(row.hora).toBe('08:00');
    expect(diaEmSaoPaulo(row.scheduled_at)).toBe('2026-12-17');
    expect(formatTime(row.scheduled_at)).toBe('08:00');
  });

  it('00:30 nao vai para o dia anterior', async () => {
    const nome = 'Helena Ficticia Madrugada';
    await agendar(nome, '2026-12-17T00:30');
    const row = await gravado(nome);
    expect(new Date(row.scheduled_at).toISOString()).toBe('2026-12-17T03:30:00.000Z');
    expect(row.scheduled_date).toBe('2026-12-17');
    expect(row.dia).toBe('2026-12-17');
    expect(row.hora).toBe('00:30');
    expect(formatTime(row.scheduled_at)).toBe('00:30');
  });

  it('23:30 permanece no dia escolhido', async () => {
    const nome = 'Lucia Ficticia Noite';
    await agendar(nome, '2026-12-17T23:30');
    const row = await gravado(nome);
    expect(new Date(row.scheduled_at).toISOString()).toBe('2026-12-18T02:30:00.000Z');
    expect(row.scheduled_date).toBe('2026-12-17');
    expect(row.hora).toBe('23:30');
    expect(diaEmSaoPaulo(row.scheduled_at)).toBe('2026-12-17');
    expect(formatTime(row.scheduled_at)).toBe('23:30');
  });
});
