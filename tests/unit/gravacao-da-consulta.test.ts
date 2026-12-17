import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BLOCOS_FICHA, BLOCO_PSICOSSOCIAL } from '@/modules/clinical/ficha-estrutura';
import { CAMPOS_DE_TEXTO, montarGravacaoDaConsulta } from '@/modules/clinical/gravacao-da-consulta';

const AT = '11111111-1111-4111-8111-111111111111';

function form(campos: Record<string, string> = {}): FormData {
  const fd = new FormData();
  fd.set('attendance_id', AT);
  for (const [chave, valor] of Object.entries(campos)) fd.set(chave, valor);
  return fd;
}

/** Como a tela: oculto `off` e, se marcado, tambem `on`. */
function marcar(fd: FormData, nome: 'apto_altura' | 'apto_eletricidade', marcado: boolean) {
  fd.append(nome, 'off');
  if (marcado) fd.append(nome, 'on');
}

const RELATO = {
  clinical_history: 'Hipertensão controlada desde 2018, cirurgia de joelho.',
  family_history: 'Mãe diabética.',
  diagnosis: 'Lombalgia mecânica.',
  conduct: 'Analgésico se dor e reavaliação em 30 dias.',
  recommendations: 'Evitar carga acima de 15 kg.',
  restrictions: 'Sem trabalho em altura neste ciclo.',
  observations: 'Paciente colaborativo.',
  chief_complaint: 'Dor lombar ao fim do turno.',
  anamnesis: 'Início há três meses, sem irradiação.',
  personal_history: 'Apendicectomia em 2004.',
  medications: 'Losartana 50 mg.',
  allergies: 'Dipirona.',
  physical_exam: 'Coluna dolorosa à palpação.',
  conclusion: 'Quadro estável para a função.',
};

describe('gravação da consulta não apaga o que não veio neste envio', () => {
  it('persiste todo o relato, os blocos, o parecer e as aptidões', () => {
    const fd = form({
      ...RELATO,
      verdict: 'apto_com_restricoes',
      valid_until: '2027-06-01',
      alteracoes_exame_fisico: 'Coluna com contratura paravertebral.',
      'antecedentes_profissionais.acidente_trabalho': 'sim',
      'antecedentes_pessoais.cirurgias': 'sim',
      'estilo_vida.tabagismo': 'Ex-fumante',
      'exame_fisico.coluna': 'alterado',
      'psicossocial.ideacao': 'não',
    });
    marcar(fd, 'apto_altura', true);
    marcar(fd, 'apto_eletricidade', false);

    const r = montarGravacaoDaConsulta(fd);
    expect(r.ok).toBe(true);
    if (!r.ok) return;

    for (const [chave, valor] of Object.entries(RELATO)) {
      expect(r.colunas[chave], chave).toBe(valor);
    }
    expect(r.colunas.verdict).toBe('apto_com_restricoes');
    expect(r.verdict).toBe('apto_com_restricoes');
    expect(r.colunas.valid_until).toBe('2027-06-01');
    expect(r.colunas.apto_altura).toBe(true);
    expect(r.colunas.apto_eletricidade).toBe(false);
    expect(r.colunas.alteracoes_exame_fisico).toBe('Coluna com contratura paravertebral.');
    expect(r.colunas.antecedentes_profissionais).toEqual({ acidente_trabalho: 'sim' });
    expect(r.colunas.antecedentes_pessoais).toEqual({ cirurgias: 'sim' });
    expect(r.colunas.estilo_vida).toEqual({ tabagismo: 'Ex-fumante' });
    expect(r.colunas.exame_fisico).toEqual({ coluna: 'alterado' });
    expect(r.colunas.psicossocial).toEqual({ ideacao: 'não' });
  });

  it('envio sem a história clínica não coloca a coluna no update', () => {
    const fd = form({ observations: 'Só uma observação nova.', verdict: 'apto' });
    const r = montarGravacaoDaConsulta(fd, {
      verdict: 'apto',
      antecedentes_profissionais: { acidente_trabalho: 'sim' },
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;

    expect(r.colunas).not.toHaveProperty('clinical_history');
    expect(r.colunas).not.toHaveProperty('family_history');
    expect(r.colunas).not.toHaveProperty('diagnosis');
    expect(r.colunas).not.toHaveProperty('antecedentes_profissionais');
    expect(r.colunas).not.toHaveProperty('valid_until');
    expect(r.colunas).not.toHaveProperty('apto_altura');
    expect(r.colunas).not.toHaveProperty('alteracoes_exame_fisico');
    expect(r.colunas.observations).toBe('Só uma observação nova.');
  });

  it('campo enviado vazio apaga só esse campo', () => {
    const fd = form({ clinical_history: '   ', family_history: 'Mãe diabética.' });
    const r = montarGravacaoDaConsulta(fd);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.colunas.clinical_history).toBeNull();
    expect(r.colunas.family_history).toBe('Mãe diabética.');
  });

  it('validade vazia vira null, e validade ausente não é gravada', () => {
    const comData = form({ valid_until: '' });
    const semData = form({ observations: 'ok' });
    const a = montarGravacaoDaConsulta(comData);
    const b = montarGravacaoDaConsulta(semData);
    expect(a.ok && a.colunas.valid_until).toBeNull();
    expect(b.ok && Object.prototype.hasOwnProperty.call(b.colunas, 'valid_until')).toBe(false);
  });

  it('desmarcar aptidão grava não; omitir a caixa não grava false por cima', () => {
    const desmarcou = form();
    marcar(desmarcou, 'apto_altura', false);
    const omitiu = form({ observations: 'ok' });

    const a = montarGravacaoDaConsulta(desmarcou);
    const b = montarGravacaoDaConsulta(omitiu);
    expect(a.ok && a.colunas.apto_altura).toBe(false);
    expect(b.ok && Object.prototype.hasOwnProperty.call(b.colunas, 'apto_altura')).toBe(false);
  });

  it('uma pergunta nova do bloco não apaga as outras nem a chave antiga', () => {
    const fd = form({ 'antecedentes_profissionais.uso_epi': 'sim' });
    const r = montarGravacaoDaConsulta(fd, {
      antecedentes_profissionais: {
        acidente_trabalho: 'sim',
        exposicao_antiga: 'benzeno em 2010',
      },
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.colunas.antecedentes_profissionais).toEqual({
      exposicao_antiga: 'benzeno em 2010',
      acidente_trabalho: 'sim',
      uso_epi: 'sim',
    });
  });

  it('desmarcar uma pergunta apaga só ela', () => {
    const fd = form({
      'estilo_vida.tabagismo': '',
      'estilo_vida.alcool': 'Não',
    });
    const r = montarGravacaoDaConsulta(fd, {
      estilo_vida: { tabagismo: 'Sim', alcool: 'Diariamente' },
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.colunas.estilo_vida).toEqual({ alcool: 'Não' });
  });

  it('bloco que não apareceu na tela não entra no update', () => {
    const fd = form({ 'estilo_vida.tabagismo': 'Não' });
    const r = montarGravacaoDaConsulta(fd, {
      psicossocial: { ideacao: 'não', triste: 'sim' },
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.colunas).not.toHaveProperty('psicossocial');
  });

  it('parecer ausente neste envio continua sendo o já gravado', () => {
    const fd = form({ observations: 'correção depois de assinar' });
    const r = montarGravacaoDaConsulta(fd, { verdict: 'inapto' });
    expect(r.ok && r.verdict).toBe('inapto');
    expect(r.ok && Object.prototype.hasOwnProperty.call(r.colunas, 'verdict')).toBe(false);
  });

  it('recusa atendimento que não é uuid, sem gravar relato', () => {
    const fd = new FormData();
    fd.set('attendance_id', 'nao-e-uuid');
    fd.set('clinical_history', 'não pode ir para o banco');
    const r = montarGravacaoDaConsulta(fd);
    expect(r.ok).toBe(false);
  });

  it('todo campo de texto conhecido está na lista que a gravacao sabe preservar', () => {
    expect(CAMPOS_DE_TEXTO).toEqual(
      expect.arrayContaining([
        'clinical_history',
        'family_history',
        'personal_history',
        'diagnosis',
        'conduct',
        'recommendations',
        'observations',
        'restrictions',
        'conclusion',
        'physical_exam',
        'medications',
        'allergies',
        'anamnesis',
        'chief_complaint',
      ]),
    );
  });
});

describe('a tela manda o formulário completo, e a gravacao entende isso', () => {
  it('o formulário da consulta usa campo controlado e declara as aptidões mesmo desmarcadas', () => {
    const fonte = readFileSync(
      join(process.cwd(), 'src/modules/clinical/consultation-form.tsx'),
      'utf8',
    );
    expect(fonte).not.toMatch(/default(Value|Checked)=/);
    expect(fonte).toContain('name="apto_altura" value="off"');
    expect(fonte).toContain('name="apto_eletricidade" value="off"');

    const campos = [...fonte.matchAll(/campo\('([a-z_]+)'\)/g)].map((m) => m[1]);
    for (const campo of [
      'clinical_history',
      'family_history',
      'diagnosis',
      'conduct',
      'recommendations',
      'verdict',
      'valid_until',
      'restrictions',
      'observations',
    ]) {
      expect(campos, campo).toContain(campo);
    }
  });

  it('cada bloco da ficha tem as perguntas que o formulario esconde no envio', () => {
    const perguntas = [...BLOCOS_FICHA, BLOCO_PSICOSSOCIAL].flatMap((b) =>
      b.campos.map((c) => `${b.chave}.${c.chave}`),
    );
    expect(new Set(perguntas).size).toBe(perguntas.length);
    expect(perguntas.length).toBeGreaterThan(20);
  });
});
