import { describe, expect, it } from 'vitest';
import { diaEmSaoPaulo, formatTime } from '@/lib/format';
import { instanteDoAgendamentoAvulso } from '@/modules/scheduling/horario-avulso';

/**
 * O formulario de agendamento avulso manda o valor cru do datetime-local,
 * sem fuso. Gravado com `new Date` no servidor UTC da Vercel, 14:30 virava
 * 11:30 em Sao Paulo, e 00:30 virava 21:30 do dia anterior.
 *
 * O que a agenda mostra usa o mesmo fuso: `formatTime` para o relogio e
 * `diaEmSaoPaulo`, que e a mesma conta da coluna gerada `scheduled_date`
 * (`scheduled_at at time zone 'America/Sao_Paulo'`).
 */
function mostrado(iso: string): { dia: string; hora: string } {
  return { dia: diaEmSaoPaulo(iso), hora: formatTime(iso) };
}

describe('agendamento avulso grava o dia e a hora de Sao Paulo', () => {
  it('08:00 de expediente continua 08:00 no mesmo dia', () => {
    const gravado = instanteDoAgendamentoAvulso('2026-12-17T08:00');
    expect(gravado).toBe('2026-12-17T11:00:00.000Z');
    expect(mostrado(gravado)).toEqual({ dia: '2026-12-17', hora: '08:00' });
  });

  it('14:30 continua 14:30 no mesmo dia', () => {
    const gravado = instanteDoAgendamentoAvulso('2026-12-17T14:30');
    expect(gravado).toBe('2026-12-17T17:30:00.000Z');
    expect(mostrado(gravado)).toEqual({ dia: '2026-12-17', hora: '14:30' });
  });

  it('perto da meia-noite nao cai no dia anterior', () => {
    const gravado = instanteDoAgendamentoAvulso('2026-12-17T00:30');
    expect(gravado).toBe('2026-12-17T03:30:00.000Z');
    expect(mostrado(gravado)).toEqual({ dia: '2026-12-17', hora: '00:30' });
  });

  it('23:30 permanece no dia escolhido, mesmo com o UTC no dia seguinte', () => {
    const gravado = instanteDoAgendamentoAvulso('2026-12-17T23:30');
    expect(gravado).toBe('2026-12-18T02:30:00.000Z');
    expect(mostrado(gravado)).toEqual({ dia: '2026-12-17', hora: '23:30' });
  });

  it('aceita o valor com segundos, como alguns navegadores enviam', () => {
    expect(instanteDoAgendamentoAvulso('2026-12-17T08:00:00')).toBe('2026-12-17T11:00:00.000Z');
  });

  it('recusa texto que nao e data, para a action nao gravar um instante inventado', () => {
    expect(instanteDoAgendamentoAvulso('')).toBe('');
    expect(instanteDoAgendamentoAvulso('nao e data')).toBe('');
    expect(instanteDoAgendamentoAvulso('2026-13-45T99:99')).toBe('');
  });
});
