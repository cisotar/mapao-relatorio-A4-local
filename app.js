/*<CORE>*/
/* ====================================================================
   NÚCLEO (funções puras, sem DOM): leitura do cabeçalho, siglas, nomes
   ==================================================================== */
const Core = (() => {
  const clean = v => String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
  const norm  = v => clean(v).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();

  const PARTICLES = new Set(['DE','DA','DO','DAS','DOS','E','DI','DEL']);
  const STOP = new Set(['DE','DA','DO','DAS','DOS','E','A','O','AS','OS','EM','COM','PARA','NA','NO','NAS','NOS','POR','AO']);

  // colunas que normalmente NÃO são matérias
  const IGN_EXACT = new Set(['N','Nº','N°','NO','NUM','NUMERO','N CHAMADA','Nº CHAMADA','N° CHAMADA','CHAMADA','RA','DIG','DIGITO','RA DIG','SIT','ID','COD','SEXO','PCD','ORDEM','SEQ','DT NASC','TOTAL']);
  const IGN_PREFIX = /^(SITUACAO|SERIE|OBS|NASC|DATA|TURMA|CODIGO|PROVIDENC|CAUSAS|FREQ|DEFICIENCIA|NECESSIDADE)/;
  const GENERIC = new Set(['NOTA','NOTAS','MEDIA','MEDIAS','FALTAS','FALTA','CONCEITO','MF','MEDIA FINAL','AC','FA']);

  // Sub-cabeçalho do Mapão (linha abaixo do cabeçalho): Nº | M | F | AC por matéria. "M" = média/menção.
  const SUB_TOKENS = /^(M|F|AC|N[º°O]?|MEDIA|NOTA|MENCAO|FALTAS?)$/;
  const SUB_GRADE  = /^(M|MEDIA|NOTA|MENCAO|CONCEITO)$/;
  const FRE_AN     = /^FRE[A-Z]*\.?\s*AN\b/;   // coluna "Fre An(%)" = frequência anual do aluno (fica no bloco TOTAL do Mapão)

  // Situação do aluno -> sigla padrão. Ativo = '' (em branco).
  const STATUS_LABEL = { TR: 'Transferido', NC: 'Não comparecimento', AB: 'Abandonou', RM: 'Remanejado', RC: 'Reclassificado' };
  const STATUS_RULES = [['TR', /TRANSFER|^TR$/], ['NC', /NAO COMPAREC|^NC$/], ['AB', /ABANDON|^AB$/], ['RM', /REMANEJ|^RM$/], ['RC', /RECLASSIF|^RC$/]];
  function mapStatus(raw) {
    const t = norm(raw);
    if (!t || t === 'ATIVO' || t === 'ATIVA') return { code: '', known: true };
    for (const [code, re] of STATUS_RULES) if (re.test(t)) return { code, known: true };
    return { code: '', known: false };
  }

  // "0102 GEOGRAFIA", "SOCIOLOGIA 19872981", "Atualidades\n50254" -> sem o código numérico e seus delimitadores
  function cleanSubjectName(v) {
    const orig = clean(v); let s = orig, prev;
    do {
      prev = s;
      s = s.replace(/^\d{3,}[\s.\-–—:\/]*/, '').replace(/[\s.\-–—:\/]*\d{3,}$/, '').trim();
    } while (s !== prev);
    return s || orig;
  }

  function hasStudentBelow(rows, r, c) {
    for (let k = r + 1; k <= r + 3 && k < rows.length; k++) {
      if (/\p{L}{2,}/u.test(clean((rows[k] || [])[c]))) return true;
    }
    return false;
  }

  // Varre as primeiras linhas atrás do cabeçalho real ("ALUNO" / "ESTUDANTE")
  function findHeaderRow(rows, maxScan = 40) {
    let fallback = null;
    const lim = Math.min(rows.length, maxScan);
    for (let r = 0; r < lim; r++) {
      const row = rows[r] || [];
      const filled = row.filter(x => clean(x) !== '').length;
      for (let c = 0; c < row.length; c++) {
        const t = norm(row[c]);
        if (!t || t.length > 40) continue;
        if (/\b(ALUNOS?|ESTUDANTES?)\b/.test(t)) {
          if (filled >= 3 && hasStudentBelow(rows, r, c)) return { r, c };
          if (!fallback && filled >= 2) fallback = { r, c };
        }
      }
    }
    return fallback;
  }

  // Tenta ler Escola/Turma/Bimestre... dos blocos institucionais acima do cabeçalho
  function extractMeta(rows, limit) {
    const keys = { 'ESCOLA':'escola','UNIDADE ESCOLAR':'escola','TURMA':'turma','SERIE':'turma',
                   'BIMESTRE':'periodo','PERIODO':'periodo','TIPO FECHAMENTO':'periodo','PROFESSOR':'professor','PROFESSORA':'professor' };
    const meta = {};
    for (let r = 0; r < limit; r++) {
      const row = rows[r] || [];
      for (let c = 0; c < row.length; c++) {
        const s = clean(row[c]); if (!s) continue;
        const m = s.match(/^([^:]{2,25}):\s*(.*)$/); if (!m) continue;
        const k = keys[norm(m[1])]; if (!k || meta[k]) continue;
        let val = clean(m[2]);
        if (!val) for (let cc = c + 1; cc < row.length; cc++) if (clean(row[cc])) { val = clean(row[cc]); break; }
        if (val) meta[k] = val;
      }
    }
    return meta;
  }

  function parseRows(rows) {
    const h = findHeaderRow(rows);
    if (!h) throw new Error('Não encontrei a linha de cabeçalho: procurei "ALUNO" ou "ESTUDANTE" nas primeiras 40 linhas.');
    const header = rows[h.r] || [];
    const above = h.r > 0 ? (rows[h.r - 1] || []) : [];

    // Sub-cabeçalho (Nº | M | F | AC): a matéria ocupa um bloco de colunas e a nota é a coluna "M"
    const sub = rows[h.r + 1] || [];
    const hasSub = clean(sub[h.c]) === '' && sub.filter(x => SUB_TOKENS.test(norm(x))).length >= 3;
    const width = Math.max(header.length, hasSub ? sub.length : 0);

    const starts = [];
    for (let c = h.c + 1; c < width; c++) if (clean(header[c]) || clean(above[c])) starts.push(c);

    const subjects = [];
    starts.forEach((c, k) => {
      const end = (k + 1 < starts.length ? starts[k + 1] : width) - 1;
      let name = clean(header[c]); const up = clean(above[c]);
      if (!name) name = up;
      else if (GENERIC.has(norm(name)) && up) name = /^(NOTA|NOTAS|MEDIA|MEDIAS|CONCEITO|MF)/.test(norm(name)) ? up : up + ' – ' + name;
      name = cleanSubjectName(name);
      let col = c;
      if (hasSub) for (let x = c; x <= end; x++) if (SUB_GRADE.test(norm(sub[x]))) { col = x; break; }
      const n = norm(name);
      subjects.push({ col, full: name, ignored: IGN_EXACT.has(n) || IGN_PREFIX.test(n) || FRE_AN.test(n), hasData: false });
    });

    // Coluna "Fre An(%)": procura no sub-cabeçalho, depois no cabeçalho e na linha acima; vale a última ocorrência.
    let freCol = -1;
    [hasSub ? sub : [], header, above].some(line => {
      for (let c = line.length - 1; c > h.c; c--) if (FRE_AN.test(norm(line[c]))) { freCol = c; return true; }
      return false;
    });

    const situ = subjects.find(s => /^(SITUACAO|SIT)$/.test(norm(s.full)));
    const students = []; let blanks = 0; const seen = {}; const unknown = {};
    for (let r = h.r + (hasSub ? 2 : 1); r < rows.length; r++) {
      const row = rows[r] || [];
      const name = clean(row[h.c]);
      if (!name) { if (++blanks >= 3 && students.length) break; continue; }
      blanks = 0;
      const n = norm(name);
      if (/^(ALUNOS?|ESTUDANTES?|NOME)$/.test(n)) continue;
      if (/^(LEGENDA|LEGENDAS|TOTAL|OBS|FONTE|RESUMO)\b/.test(n) && students.length) break;
      if (!/\p{L}/u.test(name)) continue;
      const grades = subjects.map(s => clean(row[s.col]));
      grades.forEach((g, i) => { if (g !== '' && g !== '-') subjects[i].hasData = true; });
      const situRaw = situ ? clean(row[situ.col]) : '';
      const st = mapStatus(situRaw);
      if (!st.known) unknown[situRaw] = (unknown[situRaw] || 0) + 1;
      seen[n] = (seen[n] || 0) + 1;
      students.push({ name, key: n + (seen[n] > 1 ? '#' + seen[n] : ''), grades, situ: situRaw, status: st.code, freAn: freCol >= 0 ? clean(row[freCol]) : '' });
    }
    if (!students.length) throw new Error('Cabeçalho encontrado, mas não há alunos logo abaixo dele.');
    const warnings = Object.entries(unknown).map(([t, k]) => 'Situação não reconhecida "' + t + '" (' + k + ' aluno(s)): tratada como ativo.');
    return { students, subjects, meta: extractMeta(rows, h.r), headerRow: h, warnings };
  }

  // Siglas de até 3 caracteres: iniciais (várias palavras) ou 3 primeiras letras (uma palavra)
  // Exceção: "Aprofundamento de/em X" -> "AP. XXXX" (4 primeiras letras de X; ex.: AP. FILO)
  // Preferidas: siglas consagradas que a regra geral não resolveria (EF = Educação Física, não Financeira).
  const PREFERRED = { 'EDUCACAO FISICA': 'EF' };
  function makeSiglas(names) {
    const used = new Set(); const out = new Array(names.length); const todo = [];
    const keyOf = full => norm(full).replace(/[^A-Z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
    names.forEach((full, i) => {
      const p = PREFERRED[keyOf(full)];
      if (p) { out[i] = p; used.add(p); } else todo.push(i);
    });
    todo.forEach(i => {
      const words = keyOf(names[i]).split(' ').filter(Boolean);
      const sig = words.filter(w => !STOP.has(w));
      const w = sig.length ? sig : words;
      if (!w.length) { out[i] = '?'; return; }
      let alts, base;
      if (w[0] === 'APROFUNDAMENTO' && w.length > 1) {
        const r = w[1]; base = 'AP. ' + r.slice(0, 4);
        alts = [base, 'AP. ' + r.slice(0, 5), 'AP. ' + r.slice(0, 6)];
      } else {
        const cand = w.length === 1 ? w[0].slice(0, 3) : w.slice(0, 3).map(x => x[0]).join('');
        base = cand.slice(0, 2);
        alts = [cand, w[0].slice(0, 3)];
        if (w.length > 1) alts.push(w[0][0] + w[1].slice(0, 2));
      }
      let pick = alts.find(a => a && !used.has(a));
      if (!pick) { let k = 2; while (used.has(base + k)) k++; pick = base + k; }
      used.add(pick); out[i] = pick;
    });
    return out;
  }

  function titleCase(s) {
    return clean(s).toLowerCase().split(' ').map((w, i) => {
      if (i > 0 && PARTICLES.has(norm(w))) return w;
      return w.replace(/(^|[-'’])(\p{L})/gu, (m, a, b) => a + b.toUpperCase());
    }).join(' ');
  }

  // Mantém 1º e 2º nomes e o último sobrenome inteiros; abrevia os do meio só se preciso
  function abbreviateName(full, maxChars, mode) {
    full = clean(full);
    if (mode === 'never') return full;
    if (mode !== 'always' && full.length <= maxChars) return full;
    const t = full.split(' '); if (t.length < 3) return full;
    const isP = x => PARTICLES.has(norm(x));
    let second = -1;
    for (let i = 1; i < t.length; i++) if (!isP(t[i])) { second = i; break; }
    const last = t.length - 1;
    if (second < 0 || second >= last) return full;
    const mid = [];
    for (let i = second + 1; i < last; i++) if (!isP(t[i])) mid.push(i);
    if (!mid.length) return full;
    const build = k => {
      const out = [];
      t.forEach((x, i) => {
        if (i <= second || i === last) { out.push(x); return; }
        if (isP(x)) { if (i === last - 1) out.push(x); return; }   // partícula antes do último sobrenome fica
        out.push(mid.indexOf(i) < k ? x[0].toUpperCase() + '.' : x);
      });
      return out.join(' ');
    };
    if (mode === 'always') return build(mid.length);
    for (let k = 1; k <= mid.length; k++) { const s = build(k); if (s.length <= maxChars) return s; }
    return build(mid.length);
  }

  const toNum = v => {
    const s = String(v == null ? '' : v).trim().replace(',', '.');
    return /^-?\d+(\.\d+)?$/.test(s) ? parseFloat(s) : null;
  };
  const fmtGrade = v => { const t = String(v == null ? '' : v).trim(); return toNum(t) !== null ? t.replace('.', ',') : t; };

  // Nota digitada à mão: inteiro (até 3 dígitos) ou '-' (sem nota). '' = voltar ao valor da planilha; null = inválido.
  function parseIntGrade(v) {
    const t = clean(v);
    if (t === '') return '';
    if (t === '-') return '-';
    return /^\d{1,3}$/.test(t) ? String(parseInt(t, 10)) : null;
  }

  // [1,2,3,5] -> "1-3,5"
  function condense(a) {
    const n = [...new Set(a)].sort((x, y) => x - y); const out = []; let i = 0;
    while (i < n.length) {
      let j = i; while (j + 1 < n.length && n[j + 1] === n[j] + 1) j++;
      if (j - i >= 2) out.push(n[i] + '-' + n[j]); else for (let k = i; k <= j; k++) out.push(String(n[k]));
      i = j + 1;
    }
    return out.join(',');
  }

  /* ---------- Listas de causas/providências (formato v2) ----------
     Item = {id, text}. O id é estável e nunca reutilizado (contador nextId do banco).
     O número exibido no relatório é sempre índice + 1 na ordem atual; as marcações dos alunos guardam o id. */
  const MAX_ITEM_LEN = 160, MAX_ITEMS = 99;
  const emptyDB = () => ({ causas: [], provs: [], nextId: 1 });

  // Texto do textarea -> itens. Uma linha = um item. Linhas vazias são ignoradas; duplicatas (sem caixa/acento) são
  // fundidas na 1ª ocorrência; linhas acima de 160 caracteres são cortadas; passando de 99 itens o excesso é descartado.
  // rows[i] descreve a linha bruta i (usado no gutter): st = ok|empty|dup|over, n = número no relatório (0 se não vira item).
  function parseItemLines(value) {
    const raw = String(value == null ? '' : value).split(/\r\n|\r|\n/);
    while (raw.length && !clean(raw[raw.length - 1])) raw.pop();   // quebras de linha finais não contam
    const rows = [], lines = [], seen = new Set();
    let empty = 0, dup = 0, long = 0, over = 0;
    raw.forEach(r => {
      let t = clean(r);
      if (!t) { empty++; rows.push({ st: 'empty', n: 0, cut: false }); return; }
      const cut = t.length > MAX_ITEM_LEN;
      if (cut) { t = t.slice(0, MAX_ITEM_LEN).trim(); long++; }
      const k = norm(t);
      if (seen.has(k)) { dup++; rows.push({ st: 'dup', n: 0, cut }); return; }
      if (lines.length >= MAX_ITEMS) { over++; rows.push({ st: 'over', n: 0, cut }); return; }
      seen.add(k); lines.push(t); rows.push({ st: 'ok', n: lines.length, cut });
    });
    return { lines, rows, stats: { empty, dup, long, over } };
  }

  // Reconcilia o texto editado com os itens antigos, preservando ids (e, portanto, as marcações dos alunos).
  // 1) texto igual (norm: sem caixa/acento) a um item antigo => mesmo id, em qualquer posição (reordenação).
  // 2) heurística de edição: linha sem par cuja POSIÇÃO coincide com a de um item antigo que também ficou sem par
  //    => é a mesma linha reescrita, mantém o id. Quando o usuário apaga e reescreve ao mesmo tempo, isso pode
  //    associar mal; por isso só vale para posição idêntica e item órfão (nunca rouba id já casado).
  // 3) linha restante => id novo (nextId++); item antigo restante => removido.
  function reconcileItems(oldItems, value, nextId) {
    const old = Array.isArray(oldItems) ? oldItems : [];
    const { lines, stats } = parseItemLines(value);
    const oldKey = old.map(it => norm(it.text));
    const usedOld = old.map(() => false);
    const ids = lines.map(() => null);
    let kept = 0, edited = 0, added = 0;
    lines.forEach((t, j) => {
      const k = norm(t), i = oldKey.findIndex((ok, x) => !usedOld[x] && ok === k);
      if (i >= 0) { usedOld[i] = true; ids[j] = old[i].id; kept++; }
    });
    lines.forEach((t, j) => {
      if (ids[j] === null && j < old.length && !usedOld[j]) { usedOld[j] = true; ids[j] = old[j].id; edited++; }
    });
    let next = Math.max(Math.floor(+nextId) || 1, 1, ...old.map(it => it.id + 1));   // nunca reutiliza ids
    lines.forEach((t, j) => { if (ids[j] === null) { ids[j] = next++; added++; } });
    const removedIds = old.filter((it, i) => !usedOld[i]).map(it => it.id);
    return { items: lines.map((text, j) => ({ id: ids[j], text })), nextId: next, removedIds,
             stats: { ...stats, kept, edited, added, removed: removedIds.length } };
  }

  // Valida um banco v2 lido do armazenamento (nunca confiar no que veio do localStorage)
  function sanitizeDB(raw) {
    const db = emptyDB();
    if (!raw || typeof raw !== 'object') return db;
    let max = 0;
    ['causas', 'provs'].forEach(k => {
      const seen = new Set();
      (Array.isArray(raw[k]) ? raw[k] : []).forEach(it => {
        const id = it && it.id, text = it && typeof it.text === 'string' ? clean(it.text).slice(0, MAX_ITEM_LEN) : '';
        if (!Number.isInteger(id) || id < 1 || !text || seen.has(id)) return;
        seen.add(id); db[k].push({ id, text }); max = Math.max(max, id);
      });
    });
    db.nextId = Math.max(Math.floor(+raw.nextId) || 1, max + 1);
    return db;
  }

  // Migração v1 -> v2. v1: item {num,text,custom}, marcações {fileKey:{studentKey:{c:[num],p:[num]}}}.
  // v2: id = num antigo, sem "custom", marcações com id. Marcações que apontam para num inexistente são descartadas
  // (senão um id futuro poderia "ressuscitá-las" em outro item). Função pura: não toca no armazenamento.
  function migrateV1(oldDb, oldMarks) {
    const db = emptyDB(); const ok = {};
    ['causas', 'provs'].forEach(k => {
      const seen = new Set(); ok[k] = seen;
      (oldDb && Array.isArray(oldDb[k]) ? oldDb[k] : []).forEach(it => {
        const id = it && it.num, text = it && typeof it.text === 'string' ? clean(it.text).slice(0, MAX_ITEM_LEN) : '';
        if (!Number.isInteger(id) || id < 1 || !text || seen.has(id)) return;
        seen.add(id); db[k].push({ id, text });
      });
      db[k].sort((a, b) => a.id - b.id);
    });
    db.nextId = Math.max(1, ...db.causas.map(i => i.id + 1), ...db.provs.map(i => i.id + 1));
    const marks = {};
    Object.entries(oldMarks && typeof oldMarks === 'object' ? oldMarks : {}).forEach(([fk, sheet]) => {
      if (!sheet || typeof sheet !== 'object') return;
      const out = {};
      Object.entries(sheet).forEach(([sk, m]) => {
        const c = (m && Array.isArray(m.c) ? m.c : []).filter(n => ok.causas.has(n));
        const p = (m && Array.isArray(m.p) ? m.p : []).filter(n => ok.provs.has(n));
        if (c.length || p.length) out[sk] = { c, p };
      });
      marks[fk] = out;
    });
    return { db, marks };
  }

  // ids -> números exibidos (índice + 1 na lista atual); id inexistente é ignorado. Use com condense().
  function displayNums(ids, items) {
    const pos = new Map((items || []).map((it, i) => [it.id, i + 1]));
    return (Array.isArray(ids) ? ids : []).map(id => pos.get(id)).filter(n => n !== undefined);
  }
  const keepKnown = (ids, items) => { const s = new Set((items || []).map(it => it.id)); return (Array.isArray(ids) ? ids : []).filter(id => s.has(id)); };

  // só data: URL de PNG/JPEG em base64 pode entrar na ata (usado na sanitização de <img>)
  const isAllowedAtaImg = s => typeof s === 'string' && /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/.test(s);

  return { clean, norm, findHeaderRow, extractMeta, parseRows, makeSiglas, cleanSubjectName, mapStatus, STATUS_LABEL, titleCase, abbreviateName, toNum, fmtGrade, condense, parseIntGrade,
           MAX_ITEM_LEN, MAX_ITEMS, emptyDB, parseItemLines, reconcileItems, sanitizeDB, migrateV1, displayNums, keepKnown, isAllowedAtaImg };
})();
/*</CORE>*/

/* ====================================================================
   LISTAS PADRÃO DE CAUSAS E PROVIDÊNCIAS
   Lidas de causas-providencias/causas.md e providencias.md no carregamento.
   Semeiam o navegador uma única vez e alimentam "Restaurar do arquivo" do editor.
   ==================================================================== */
const DEFAULT_LISTS = { causas: [], provs: [], sugg: {} };   // sugg: causa (normalizada) -> providências sugeridas
const DEFAULT_FILES = { causas: 'causas-providencias/causas.md', provs: 'causas-providencias/providencias.md', teachers: 'professores/professores.md' };
async function fetchText(path) {
  const r = await fetch(path, { cache: 'no-cache' });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.text();
}
function parseListMd(text) {   // um item por linha; ignora títulos (#) e linhas vazias; aceita "- item"
  const seen = new Set(), out = [];
  String(text).split(/\r?\n/).forEach(raw => {
    if (/^\s+[-*•]\s/.test(raw)) return;   // subitem recuado = providência sugerida (ver parseSuggestions)
    const t = raw.replace(/^\s*[-*•]\s+/, '').replace(/\s+/g, ' ').trim();
    if (!t || /^#/.test(raw.trim())) return;
    const k = t.toLowerCase(); if (seen.has(k)) return; seen.add(k); out.push(t.slice(0, 300));
  });
  return out.slice(0, 200);
}
function parseSuggestions(text) {   // "- causa" seguida de subitens recuados "  - providência"
  const out = {}; let cur = null;
  String(text).split(/\r?\n/).forEach(raw => {
    if (/^\s+[-*•]\s/.test(raw)) { if (cur) cur.push(Core.norm(raw.replace(/^\s*[-*•]\s+/, ''))); }
    else if (/^[-*•]\s/.test(raw)) cur = out[Core.norm(raw.replace(/^[-*•]\s+/, ''))] = [];
  });
  return out;
}
async function loadDefaultLists() {   // true se as duas listas foram lidas
  try {
    const [c, p] = await Promise.all([fetchText(DEFAULT_FILES.causas), fetchText(DEFAULT_FILES.provs)]);
    DEFAULT_LISTS.causas = parseListMd(c); DEFAULT_LISTS.provs = parseListMd(p); DEFAULT_LISTS.sugg = parseSuggestions(c);
    return DEFAULT_LISTS.causas.length + DEFAULT_LISTS.provs.length > 0;
  } catch { return false; }
}

/* ====================================================================
   PERSISTÊNCIA – hoje localStorage. Para o Supabase, basta reimplementar
   estes métodos (todos já são async) com supabase.from(...).select/upsert.
   ==================================================================== */
const Repo = {
  _g(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
  _s(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } },   // false = falhou (ex.: armazenamento cheio)
  // v1 -> v2 (ver Core.migrateV1). Roda uma vez, na primeira leitura. As chaves v1 só são apagadas depois de
  // reler o v2 gravado e conferir que é idêntico; se algo falhar, o v1 fica intacto e a migração tenta de novo.
  _migrated: false,
  _migrate() {
    if (this._migrated) return; this._migrated = true;
    try {
      if (localStorage.getItem('mapao.db.v2') !== null) return;
      const oldDb = this._g('mapao.db.v1', null), oldMarks = this._g('mapao.marks.v1', null);
      if (!oldDb && !oldMarks) return;
      const out = Core.migrateV1(oldDb, oldMarks);
      this._s('mapao.marks.v2', out.marks);
      this._s('mapao.db.v2', out.db);   // o banco v2 é o marcador de "migrado": por último
      const same = (k, v) => JSON.stringify(this._g(k, null)) === JSON.stringify(v);
      if (same('mapao.marks.v2', out.marks) && same('mapao.db.v2', out.db)) {
        localStorage.removeItem('mapao.db.v1'); localStorage.removeItem('mapao.marks.v1');
      } else { localStorage.removeItem('mapao.db.v2'); localStorage.removeItem('mapao.marks.v2'); }
    } catch { /* mantém o v1 */ }
  },
  // Listas padrão (DEFAULT_LISTS, vindas dos md): na primeira abertura, acrescenta ao banco salvo os itens padrão que
  // ainda não existem (comparação sem caixa/acento) e grava. Vale para banco novo OU já existente (inclusive vazio).
  // Um marcador impede que isso se repita: se o usuário editar, apagar ou limpar as listas depois, o padrão não volta.
  async getDB() {
    this._migrate();
    const db = Core.sanitizeDB(this._g('mapao.db.v2', null));
    try {
      if (localStorage.getItem('mapao.defaults.v1') === null && (DEFAULT_LISTS.causas.length || DEFAULT_LISTS.provs.length)) {   // sem arquivo lido: tenta de novo no próximo load
        let next = db.nextId;
        ['causas', 'provs'].forEach(k => {
          const have = new Set(db[k].map(it => Core.norm(it.text)));
          DEFAULT_LISTS[k].forEach(t => {
            if (have.has(Core.norm(t)) || db[k].length >= Core.MAX_ITEMS) return;
            db[k].push({ id: next++, text: t }); have.add(Core.norm(t));
          });
        });
        db.nextId = next;
        this._s('mapao.db.v2', db);
        localStorage.setItem('mapao.defaults.v1', '1');
      }
    } catch { /* sem armazenamento: segue com o banco lido */ }
    return db;
  },   // causas/providências {causas,provs,nextId}
  async saveDB(db)     { this._s('mapao.db.v2', db); },
  async getPrefs()     { return this._g('mapao.prefs.v1', null); },        // cabeçalho + opções
  async savePrefs(p)   { this._s('mapao.prefs.v1', p); },
  async getMarks(fk)   { this._migrate(); return (this._g('mapao.marks.v2', {}))[fk] || {}; },   // por planilha/aluno: {c:[id], p:[id]}
  async saveMarks(fk, m) { const all = this._g('mapao.marks.v2', {}); all[fk] = m; this._s('mapao.marks.v2', all); },
  async getBackupInfo() { const b = this._g('mapao.backup.v1', null); return { last: (b && b.last) || 0, snooze: (b && b.snooze) || 0 }; },   // último backup completo e adiamento do aviso (ms)
  async saveBackupInfo(b) { this._s('mapao.backup.v1', { last: b.last || 0, snooze: b.snooze || 0 }); },
  async getLogos()     { const l = this._g('mapao.logos.v1', null); return { esq: (l && l.esq) || null, dir: (l && l.dir) || null, selo: (l && l.selo) || null }; },   // logos do cabeçalho e imagem da ata (globais)
  async saveLogos(l)   { this._s('mapao.logos.v1', { esq: l.esq || null, dir: l.dir || null, selo: l.selo || null }); },
  async getAta(fk)     { return (this._g('mapao.ata.v1', {}))[fk] || null; },    // ata por planilha: {html, updatedAt}
  async saveAta(fk, a) { const all = this._g('mapao.ata.v1', {}); all[fk] = a; this._s('mapao.ata.v1', all); },
  async deleteAta(fk)  { const all = this._g('mapao.ata.v1', {}); if (fk in all) { delete all[fk]; this._s('mapao.ata.v1', all); } },

  // ---- Professores por turma (folha de assinaturas) ----
  async getTeachers()    { const t = this._g('mapao.teachers.v1', {}); return t && typeof t === 'object' && !Array.isArray(t) ? t : {}; },
  async saveTeachers(t)  { return this._s('mapao.teachers.v1', t); },

  // ---- Histórico de relatórios ----
  // Índice (lista leve) em 'mapao.reports.v1'; cada relatório guarda a planilha lida em 'mapao.rep.v1.<id>'.
  // As edições do usuário (marcações, notas editadas) e a ata continuam em marks/ata, com o id do relatório como chave.
  async listReports()          { const l = this._g('mapao.reports.v1', []); return Array.isArray(l) ? l.filter(e => e && typeof e.id === 'string') : []; },
  async saveReportIndex(list)  { return this._s('mapao.reports.v1', list); },
  async getReport(id)          { return this._g('mapao.rep.v1.' + id, null); },
  async saveReport(id, snap)   { return this._s('mapao.rep.v1.' + id, snap); },
  async deleteReport(id) {
    try { localStorage.removeItem('mapao.rep.v1.' + id); } catch {}
    this._s('mapao.reports.v1', (await this.listReports()).filter(e => e.id !== id));
    const mk = this._g('mapao.marks.v2', {}); if (id in mk) { delete mk[id]; this._s('mapao.marks.v2', mk); }
    const at = this._g('mapao.ata.v1', {}); if (id in at) { delete at[id]; this._s('mapao.ata.v1', at); }
  }
};

/* ====================================================================
   APLICAÇÃO
   ==================================================================== */
(() => {
'use strict';
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const PX_PER_MM = 96 / 25.4;
const A4_H = 281;   // 297mm - 2×8mm de margem

const S = {
  wb: null, fileName: '', fileKey: '', sheetNames: [],
  students: [], subjects: [],
  meta: { escola: '', turma: '', periodo: '', professor: '', data: '' },
  opts: { media: 5, nameMode: 'auto', caseMode: 'title', legend: 'all', totals: true, freAn: true, colAvg: true, colRed: true, qcColAvg: false, qcColRed: false, freMin: 80, histSort: 'upd-desc', seg: 'all', zoom: 100, printHL: false, sign: true, view: 'a4', showInactive: true, sidebar: true, sec: {} },
  db: Core.emptyDB(), layout: null,
  logos: { esq: null, dir: null, selo: null }, ata: '', teachers: {},   // teachers: { 'S2A': { label: '2ª série A', rows: [{ nome, comp }] } }
  reportId: null, reportName: '', bim: 0, sheet: '', freshId: null, bim4: null   // bim4: frequência do 4º bimestre (quinto conceito) · relatório aberto (null = planilha de exemplo)
};
let ataPendingLogo = null;

/* ---------- mensagens ---------- */
function msg(text, type) {
  const el = $('#msg');
  if (!text) { el.classList.add('hidden'); return; }
  el.className = 'no-print mb-4 rounded-lg px-4 py-3 text-sm ' +
    (type === 'error' ? 'bg-red-50 text-red-800 border border-red-200' : type === 'info' ? 'bg-slate-50 text-slate-700 border border-slate-200' : 'bg-amber-50 text-amber-900 border border-amber-200');
  el.textContent = text;
}
let toastT;
function toast(t) { const el = $('#toast'); el.textContent = t; el.classList.remove('hidden'); clearTimeout(toastT); toastT = setTimeout(() => el.classList.add('hidden'), 2200); }

/* ---------- leitura de arquivos ---------- */
async function readWorkbook(file) {
  const ext = file.name.split('.').pop().toLowerCase();
  const buf = await file.arrayBuffer();
  if (['csv', 'tsv', 'txt'].includes(ext)) {
    let text;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); }
    catch { text = new TextDecoder('windows-1252').decode(buf); }
    text = text.replace(/^\uFEFF/, '');
    const sample = text.split(/\r?\n/).slice(0, 15).join('\n');
    const cnt = ch => sample.split(ch).length - 1;
    const FS = [[';', cnt(';')], [',', cnt(',')], ['\t', cnt('\t')]].sort((a, b) => b[1] - a[1])[0][0];
    return XLSX.read(text, { type: 'string', FS });
  }
  return XLSX.read(buf, { type: 'array' });
}
const sheetRows = n => XLSX.utils.sheet_to_json(S.wb.Sheets[n], { header: 1, raw: false, defval: '', blankrows: true });

async function handleFile(file, onDone, quiet) {
  try {
    msg('');
    if (typeof XLSX === 'undefined') throw new Error('A biblioteca SheetJS não carregou (sem internet?). Verifique a conexão e recarregue a página.');
    S.wb = await readWorkbook(file);
    S.fileName = file.name;
    S.sheetNames = S.wb.SheetNames.slice();
    let pick = null;
    for (const n of S.sheetNames) { if (Core.findHeaderRow(sheetRows(n))) { pick = n; break; } }
    if (!pick) throw new Error('Não encontrei a linha de cabeçalho com "ALUNO" ou "ESTUDANTE" nas primeiras linhas de nenhuma aba.');
    const sel = $('#sheetSelect');
    sel.innerHTML = S.sheetNames.map(n => `<option ${n === pick ? 'selected' : ''}>${esc(n)}</option>`).join('');
    $('#sheetBox').classList.toggle('hidden', S.sheetNames.length < 2);
    S.sheet = pick;
    await startUpload(sheetRows(pick), pick, false, onDone, quiet);
  } catch (e) { msg(e.message || String(e), 'error'); if (onDone) onDone(); }
}

// Várias planilhas: uma confirmação só; depois cada arquivo segue o fluxo normal (bimestre), um por vez
const MU = { ok: null, done: true };
function confirmMulti(n) {
  return new Promise(resolve => {
    $('#multiTitle').textContent = 'Confirma o envio de ' + n + ' arquivos?';
    MU.done = false;
    MU.ok = () => { if (MU.done) return; MU.done = true; resolve(true); Dlg.close($('#multiModal')); };
    Dlg.open($('#multiModal'), { onOk: MU.ok, focus: '#multiOk', onClose: () => { if (!MU.done) { MU.done = true; resolve(false); } } });
  });
}
async function handleFiles(files) {
  const arr = Array.from(files);
  if (arr.length < 2) { if (arr[0]) handleFile(arr[0]); return; }
  if (!await confirmMulti(arr.length)) { toast('Envio cancelado.'); return; }
  for (let i = 0; i < arr.length; i++) await new Promise(done => handleFile(arr[i], done, i < arr.length - 1));
}

// Monta o estado a partir da planilha lida (res) ou de um relatório salvo (saved = true: mantém matérias marcadas e siglas)
async function applyRes(res, fileKey, saved) {
  S.fileKey = fileKey;
  const savedAta = await Repo.getAta(fileKey);
  if (savedAta && !S.logos.selo) {   // ata antiga com imagem embutida: vira a imagem global (vale para todos os relatórios)
    const tpl = document.createElement('template'); tpl.innerHTML = String(savedAta.html || '');
    const old = tpl.content.querySelector('img.ata-selo'), osrc = old && old.getAttribute('src');
    if (osrc && Core.isAllowedAtaImg(osrc)) { S.logos.selo = osrc; Repo.saveLogos(S.logos); }
  }
  S.ata = savedAta ? sanitizeAta(savedAta.html) : '';   // uma ata por relatório; sem registro, usa o modelo (abaixo, já com série/turma/curso)
  ataSetStatus(savedAta ? 'Salvo ✓' : '');
  S.students = res.students.map(s => ({ ...s, freAn: s.freAn || '', causas: [], provs: [], finalMan: '', freAn4: '', edits: {}, orig: s.grades.slice() }));
  S.subjects = res.subjects.map((s, i) => ({ ...s, i, include: saved ? !!s.include : !s.ignored }));   // novas planilhas: todas as matérias (mesmo vazias) entram marcadas
  if (saved) S.subjects.forEach(s => { s.sigla = s.sigla || '?'; });
  else { const sig = Core.makeSiglas(S.subjects.map(s => s.full)); S.subjects.forEach((s, i) => { s.sigla = sig[i]; }); }
  Object.entries(res.meta || {}).forEach(([k, v]) => { S.meta[k] = v; });
  if (!savedAta) S.ata = ataDefault(S.reportId ? reportCtx() : null);
  const marks = await Repo.getMarks(fileKey);
  // marcações guardam id; ids removidos (ex.: lista editada com outra planilha aberta) são filtrados e limpos do armazenamento
  let pruned = false;
  S.students.forEach(st => {
    const m = marks[st.key]; if (!m) return;
    st.causas = Core.keepKnown(m.c, S.db.causas); st.provs = Core.keepKnown(m.p, S.db.provs); st.finalMan = validFinal(m.f);
    Object.entries(m.g && typeof m.g === 'object' ? m.g : {}).forEach(([k, v]) => {   // notas editadas: só se a matéria ainda existir
      const sj = S.subjects.find(x => gk(x) === k), iv = Core.parseIntGrade(v);
      if (sj && iv) { st.grades[sj.i] = iv; st.edits[k] = iv; }
    });
    if (st.causas.length !== (m.c || []).length || st.provs.length !== (m.p || []).length) pruned = true;
  });
  if (pruned) saveMarks();
  S.bim4 = null;
  if (S.bim === QC) {   // quinto conceito: frequência anual vem do relatório do 4º bimestre da turma
    S.bim4 = await bim4Freq(S.meta.turma, S.reportName, S.fileName);
    if (S.bim4) S.students.forEach(st => { st.freAn4 = S.bim4.map.get(st.key) || ''; });
  }
  setFileLabel();
  syncMetaInputs(); renderSubjList(); persistPrefs(); refresh();
  const warns = (res.warnings || []).slice();
  if (S.bim === QC && !S.bim4) warns.push('Quinto conceito: não há relatório do 4º bimestre desta turma no histórico, então a frequência anual não aparece e ninguém é retido por frequência automaticamente.');
  if (warns.length) msg(warns.join(' '), 'warn');
  else if (!S.subjects.some(s => s.include)) msg('Nenhuma matéria foi marcada automaticamente. Selecione-as na barra lateral.', 'warn');
}

function setFileLabel() {
  const n = S.subjects.filter(s => s.include).length;
  const head = S.reportId ? S.reportName + ' · ' + bimLabel(S.bim) : S.fileName;
  $('#fileName').textContent = head + ' — ' + S.students.length + ' alunos, ' + n + ' matérias';
}

// Planilha de exemplo: não entra no histórico
async function ingest(rows, fileKey) {
  S.reportId = null; S.reportName = ''; S.bim = 0; S.freshId = null;
  await applyRes(Core.parseRows(rows), fileKey, false);
  if (location.hash !== '#/' && location.hash !== '') location.hash = '#/';
}

/* ---------- histórico de relatórios ---------- */
// Além dos 4 bimestres, o Conselho Final ("quinto conceito") entra no histórico como um 5º período.
// Nele, as colunas CAUSAS e PROVIDÊNCIAS dão lugar a uma única: SITUAÇÃO (resultado final do aluno).
const QC = 5;
const BIMS = [1, 2, 3, 4, QC];
const bimLabel = n => n === QC ? 'Quinto conceito' : n + 'º bimestre';
const isQC = () => S.bim === QC;
const FINAL = [['AP', 'Aprovado(a)'], ['APC', 'Aprovado(a) pelo conselho'], ['PP', 'Promovido parcialmente'],
               ['RF', 'Retido por frequência insuficiente'], ['RR', 'Retido por rendimento insuficiente']];
const FINAL_DEF = 'AP';
const finalOf = v => (FINAL.some(([k]) => k === v) ? v : FINAL_DEF);
const validFinal = v => (FINAL.some(([k]) => k === v) ? v : '');   // '' = sem escolha manual (situação automática)
const finalLabel = v => FINAL.find(([k]) => k === finalOf(v))[1];
// Situação automática do quinto conceito (vale enquanto o conselho não escolher outra à mão):
// frequência anual < 75% -> retido por frequência; senão, qualquer nota < 5 -> aprovado pelo conselho; senão, aprovado.
const QC_FRE_MIN = 75, QC_NOTA_MIN = 5;
const toPct = v => { const n = parseFloat(String(v == null ? '' : v).replace(',', '.')); return Number.isFinite(n) ? n : null; };
const autoFinalFrom = (nums, fre) => fre !== null && fre < QC_FRE_MIN ? 'RF' : nums.some(n => n !== null && n < QC_NOTA_MIN) ? 'APC' : 'AP';
const freOf = st => st.freAn || st.freAn4 || '';   // a planilha do quinto conceito não traz Fre An: vem do 4º bimestre
const autoFinal = st => autoFinalFrom(activeSubjects().map(sj => Core.toNum(st.grades[sj.i])), toPct(freOf(st)));
const effFinal = st => st.finalMan || autoFinal(st);
// Frequência anual do 4º bimestre da mesma turma (o mais recente; turma idêntica tem preferência). null = não há relatório.
async function bim4Freq(turma, ...texts) {
  const c = classOf(turma, ...texts); if (!c) return null;
  const t = Core.norm(turma);
  const cands = (await Repo.listReports()).filter(e => e.bim === 4 && (classOf(e.turma, e.name, e.fileName) || {}).key === c.key)
    .sort((a, b) => (Core.norm(b.turma) === t) - (Core.norm(a.turma) === t) || (b.updatedAt || 0) - (a.updatedAt || 0));
  for (const e of cands) {
    const snap = await Repo.getReport(e.id); if (!snap || !Array.isArray(snap.students)) continue;
    const map = new Map(); snap.students.forEach(x => { if (x && x.freAn) map.set(x.key, x.freAn); });
    return { name: e.name, map };
  }
  return null;
}
const fmtDate = t => t ? new Date(t).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '';

// "3bim1a.xlsx", "Conselho Terceiro Bimestre", "2º bimestre" -> 1..4; "Conselho Final (QUINTO CONCEITO)" -> 5 (0 = não deu para adivinhar)
function guessBim(text) {
  const t = Core.norm(text), w = { PRIMEIRO: 1, SEGUNDO: 2, TERCEIRO: 3, QUARTO: 4 };
  if (/QUINTO[\s_]*CONCEITO|5[\s_]*[º°O]?[\s_]*CONCEITO|CONSELHO[\s_]*FINAL/.test(t)) return QC;
  let m = t.match(/(PRIMEIRO|SEGUNDO|TERCEIRO|QUARTO)[\s_]*BIM/); if (m) return w[m[1]];
  m = t.match(/([1-4])[\s_]*[º°O]?[\s_]*BIM/); return m ? +m[1] : 0;
}
function uniqueName(base, list, bim) {   // único dentro do bimestre (o mesmo nome pode existir em bimestres diferentes)
  const taken = new Set(list.filter(e => !bim || e.bim === bim).map(e => e.name.toLowerCase())); base = (base || 'Relatório').slice(0, 80);
  if (!taken.has(base.toLowerCase())) return base;
  const root = base.replace(/\s*\(\d+\)$/, '') || base;   // "nome (2)" duplicado vira "nome (3)", não "nome (2) (2)"
  let k = 2; while (taken.has((root + ' (' + k + ')').toLowerCase())) k++;
  return root + ' (' + k + ')';
}

// ----- modal de bimestre -----
const B = { sel: 0, ok: null, cancel: null, done: false };
function renderBim() {
  $('#bimPills').innerHTML = BIMS.map(n => `<div class="pill ${B.sel === n ? 'on' : ''}" role="radio" aria-checked="${B.sel === n}" tabindex="0" data-bim="${n}"><span class="pn">${n}</span><span>${bimLabel(n)}</span></div>`).join('');
  $('#bimOk').disabled = !B.sel;
}
function askBim(label, guess, onOk, onCancel) {
  B.sel = guess || 0; B.done = false; B.ok = onOk; B.cancel = onCancel || null;
  $('#bimFile').textContent = label; renderBim();
  Dlg.open($('#bimModal'), { onOk: confirmBim, focus: '.pill.on', onClose: () => { if (!B.done && B.cancel) B.cancel(); } });
}
function confirmBim() {
  if (!B.sel) return;
  B.done = true; const f = B.ok, b = B.sel;
  Dlg.close($('#bimModal'));
  Promise.resolve(f(b)).catch(e => msg(e.message || String(e), 'error'));
}

function reportLabel(sheet) {
  const base = S.fileName.replace(/\.[^.]+$/, '');
  return S.sheetNames.length > 1 && sheet ? base + ' – ' + sheet : base;
}
// Lê a planilha (erros aparecem antes do modal) e pergunta o bimestre; só então o relatório é criado
async function startUpload(rows, sheet, replacePristine, onDone, quiet) {
  const res = Core.parseRows(rows);
  const label = shortName(parseTurmaInfo(res.meta.turma, S.fileName)) || reportLabel(sheet), gp = guessBim(res.meta.periodo || ''), guess = gp === QC ? QC : guessBim(S.fileName) || gp;   // o cabeçalho "Conselho Final (QUINTO CONCEITO)" vence o nome do arquivo
  askBim(label, guess, async bim => {
    if (replacePristine) await dropIfPristine();   // trocou de aba sem ter mexido no relatório: não deixa lixo no histórico
    await createReport(res, label, sheet, bim, quiet);
    if (onDone) onDone();
  }, () => { if (replacePristine) $('#sheetSelect').value = S.sheet; else toast('Envio cancelado.'); if (onDone) onDone(); });
}

async function createReport(res, label, sheet, bim, quiet) {
  const list = await Repo.listReports();
  const id = 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  S.reportId = id; S.reportName = uniqueName(label, list, bim); S.bim = bim; S.sheet = sheet; S.freshId = id;
  await applyRes(res, id, false);
  const ok = await persistReport(true);
  if (!ok) toast('Não foi possível salvar no histórico (armazenamento do navegador cheio?).');
  updateHistCount();
  location.hash = '#/r/' + id;
  if (!quiet) showReportModal(true);
}

async function dropIfPristine() {
  if (!S.reportId || S.freshId !== S.reportId) return;
  if (S.students.some(st => st.causas.length || st.provs.length || st.finalMan || Object.keys(st.edits).length)) return;
  if (await Repo.getAta(S.reportId)) return;
  await Repo.deleteReport(S.reportId); S.reportId = null;
}

async function syncIndex(touch, isNew) {
  if (!S.reportId) return true;
  const list = await Repo.listReports();
  let e = list.find(x => x.id === S.reportId);
  if (!e) { if (!isNew) return true; e = { id: S.reportId, createdAt: Date.now() }; list.push(e); }
  Object.assign(e, { name: S.reportName, bim: S.bim, fileName: S.fileName, students: S.students.length,
    edited: S.students.reduce((a, st) => a + Object.keys(st.edits).length, 0), turma: S.meta.turma || '', periodo: S.meta.periodo || '' });
  if (touch || isNew) e.updatedAt = Date.now();
  return Repo.saveReportIndex(list);
}
// Planilha lida + configuração de matérias/cabeçalho. As notas originais ficam aqui; as edições ficam em marks.
async function persistReport(isNew) {
  if (!S.reportId) return true;
  repPending = false;
  const snap = {
    students: S.students.map(s => ({ name: s.name, key: s.key, grades: s.orig, situ: s.situ, status: s.status, freAn: s.freAn || '' })),
    subjects: S.subjects.map(s => ({ col: s.col, full: s.full, ignored: s.ignored, hasData: s.hasData, include: s.include, sigla: s.sigla })),
    meta: { escola: S.meta.escola || '', turma: S.meta.turma || '', periodo: S.meta.periodo || '', professor: S.meta.professor || '' }
  };
  const ok = await Repo.saveReport(S.reportId, snap);
  return (await syncIndex(true, isNew)) && ok;
}
let repT = null, repPending = false;
function persistReportSoon() { if (!S.reportId) return; repPending = true; clearTimeout(repT); repT = setTimeout(() => persistReport(), 400); }
async function flushReport() { clearTimeout(repT); if (repPending) await persistReport(); }

async function openReport(id) {
  const idx = (await Repo.listReports()).find(x => x.id === id), snap = idx && await Repo.getReport(id);
  if (!idx || !snap || !Array.isArray(snap.students) || !Array.isArray(snap.subjects)) { toast('Relatório não encontrado.'); location.hash = '#/historico'; return; }
  msg('');
  S.reportId = id; S.reportName = idx.name; S.bim = idx.bim; S.fileName = idx.fileName || idx.name; S.freshId = null; S.wb = null;
  $('#sheetBox').classList.add('hidden');
  await applyRes({ students: snap.students, subjects: snap.subjects, meta: snap.meta || {}, warnings: [] }, id, true);
  showReportModal(false);
}
function resetCurrent() {
  S.reportId = null; S.reportName = ''; S.bim = 0; S.students = []; S.subjects = []; S.fileKey = ''; S.wb = null;
  $('#fileName').textContent = ''; $('#sheetBox').classList.add('hidden'); refresh();
}

// ----- página do histórico -----
// bimestre atual pela data: fev–abr = 1º, mai–jul = 2º, ago–out = 3º, nov–jan = 4º
const currentBim = (d = new Date()) => { const m = d.getMonth() + 1; return m >= 2 && m <= 4 ? 1 : m >= 5 && m <= 7 ? 2 : m >= 8 && m <= 10 ? 3 : 4; };
const H = { filter: 0, sel: new Set(), open: new Set([currentBim(), ...([12, 1].includes(new Date().getMonth() + 1) ? [QC] : [])]) };   // dez/jan: conselho final também aberto   // open: bimestres expandidos (sanfona)   // sel: ids marcados para ação em lote
const cmpNat = (a, b) => String(a).localeCompare(String(b), 'pt-BR', { numeric: true, sensitivity: 'base' });
const SORTS = {
  'upd-desc': (a, b) => (b.updatedAt || 0) - (a.updatedAt || 0),
  'upd-asc':  (a, b) => (a.updatedAt || 0) - (b.updatedAt || 0),
  'cre-desc': (a, b) => (b.createdAt || 0) - (a.createdAt || 0),
  'cre-asc':  (a, b) => (a.createdAt || 0) - (b.createdAt || 0),
  'name-asc': (a, b) => cmpNat(a.name, b.name),
  'name-desc': (a, b) => cmpNat(b.name, a.name),
  'edit-desc': (a, b) => (b.edited || 0) - (a.edited || 0) || cmpNat(a.name, b.name)
};
// Segmento da turma: "ano" (5º a 9º) = Ensino Fundamental; "série" (1ª a 3ª) = Ensino Médio; sem turma reconhecida = ''
const SEGS = [['all', 'Fund. e EM'], ['fund', 'Só Fund.'], ['em', 'Só EM']];
const SEG_LABEL = { fund: 'Fund.', em: 'EM' };
const segOf = e => { const c = classOf(e.turma, e.name, e.fileName); return !c ? '' : c.key[0] === 'S' ? 'em' : 'fund'; };
const curSeg = () => (SEGS.some(([k]) => k === S.opts.seg) ? S.opts.seg : 'all');
const inSeg = e => curSeg() === 'all' || segOf(e) === curSeg();
const SEG_ORD = { fund: 0, em: 1, '': 2 };
function renderSegGroups() {
  $$('[data-seg-group]').forEach(g => {   // cria uma vez; depois só atualiza aria-pressed (mantém o foco do teclado)
    if (!g.children.length) g.innerHTML = SEGS.map(([k, t]) => `<button type="button" data-seg="${k}">${t}</button>`).join('');
    g.querySelectorAll('[data-seg]').forEach(b => b.setAttribute('aria-pressed', b.dataset.seg === curSeg()));
  });
}
async function updateHistCount() {
  const n = (await Repo.listReports()).length; $('#histCount').textContent = n ? n + (n === 1 ? ' ata' : ' atas') : '';
  if ($('#sbAtas').open) renderSbAtas();
}
// dropdown da barra lateral com todas as atas, agrupadas por bimestre
async function renderSbAtas() {
  const list = (await Repo.listReports()).slice().sort((a, b) => a.name.localeCompare(b.name, 'pt-BR', { numeric: true }));
  if (!list.length) { $('#sbAtasList').innerHTML = '<p>Nenhuma ata gerada ainda.</p>'; return; }
  const groups = [...BIMS, 0].map(n => [n, list.filter(e => n ? e.bim === n : !BIMS.includes(e.bim))]).filter(([, l]) => l.length);
  $('#sbAtasList').innerHTML = groups.map(([n, l]) => `<h3>${n ? bimLabel(n) : 'Sem bimestre'}</h3>` +
    l.map(e => `<a href="#/r/${esc(e.id)}" title="${esc(e.name)}"${e.id === S.reportId ? ' aria-current="page"' : ''}>${esc(e.name)}</a>`).join('')).join('');
}

async function histRender() {
  const sortKey = SORTS[S.opts.histSort] ? S.opts.histSort : 'upd-desc';
  const every = (await Repo.listReports()).slice().sort(SORTS[sortKey]), list = every.filter(inSeg);   // list: só o segmento escolhido
  H.sel = new Set([...H.sel].filter(id => list.some(e => e.id === id)));
  $('#histSort').value = sortKey;
  renderSegGroups();
  const cnt = n => list.filter(e => !n || e.bim === n).length;
  $('#histPills').innerHTML = [0, ...BIMS].map(n => `<div class="pill ${H.filter === n ? 'on' : ''}" role="button" tabindex="0" aria-pressed="${H.filter === n}" data-hf="${n}"><span>${n ? bimLabel(n) : 'Todos'}</span><span class="pn">${cnt(n)}</span></div>`).join('');
  const row = e => `<div class="flex items-center gap-3 flex-wrap rounded-lg border ${H.sel.has(e.id) ? 'border-indigo-300 bg-indigo-50/40' : 'border-slate-200 bg-white'} px-4 py-3" data-rid="${esc(e.id)}">
      <input type="checkbox" data-hsel class="h-4 w-4 shrink-0" aria-label="Selecionar ${esc(e.name)}" ${H.sel.has(e.id) ? 'checked' : ''}>
      <div class="min-w-0 flex-1">
        <a href="#/r/${esc(e.id)}" class="font-semibold text-indigo-700 hover:underline break-all">${esc(e.name)}</a>${segOf(e) ? ` <span class="ml-1 rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-600">${SEG_LABEL[segOf(e)]}</span>` : ''}
        ${[e.turma, e.periodo].filter(Boolean).length ? `<p class="text-xs text-slate-500">${[e.turma, e.periodo].filter(Boolean).map(esc).join(' · ')}</p>` : ''}
        <p class="text-xs text-slate-500">${e.students || 0} aluno(s) · ${e.edited || 0} nota(s) editada(s) · atualizado em ${esc(fmtDate(e.updatedAt))}</p>
      </div>
      <select data-hbim aria-label="Bimestre de ${esc(e.name)}" class="border rounded-md px-2 py-1 text-sm">${BIMS.map(b => `<option value="${b}" ${b === e.bim ? 'selected' : ''}>${bimLabel(b)}</option>`).join('')}</select>
      <a href="#/r/${esc(e.id)}" class="rounded-md border px-3 py-1.5 text-sm hover:bg-slate-50">Abrir</a>
      <button type="button" data-hren class="rounded-md border px-3 py-1.5 text-sm hover:bg-slate-50">Renomear</button>
      <button type="button" data-hdel class="rounded-md border border-red-200 px-3 py-1.5 text-sm text-red-700 hover:bg-red-50">Excluir</button>
    </div>`;
  const cur = currentBim();
  const groups = (H.filter ? [H.filter] : BIMS).map(b => [b, list.filter(e => e.bim === b)]).filter(([b, a]) => a.length || (!H.filter && b === cur && list.length));
  const html = groups.map(([b, a]) => { const open = H.open.has(b);
    return `<div class="mt-5 mb-2 flex items-center gap-2 text-sm font-semibold text-slate-600"><input type="checkbox" data-hgrp="${b}" class="h-4 w-4" aria-label="Selecionar todos do ${bimLabel(b)}" ${a.length && a.every(e => H.sel.has(e.id)) ? 'checked' : ''} ${a.length ? '' : 'disabled'}>
      <button type="button" data-hacc="${b}" aria-expanded="${open}" aria-controls="hacc-${b}" class="flex flex-1 items-center gap-2 text-left font-semibold hover:text-slate-900"><span aria-hidden="true" class="inline-block w-3 text-xs transition-transform ${open ? 'rotate-90' : ''}">▶</span>${bimLabel(b)} <span class="font-normal text-slate-400">(${a.length})</span>${b === cur ? ' <span class="rounded-full bg-indigo-100 px-2 py-0.5 text-xs font-medium text-indigo-700">atual</span>' : ''}</button></div>
      <div id="hacc-${b}" class="space-y-2" ${open ? '' : 'hidden'}>${a.length ? a.map(row).join('') : '<p class="text-sm text-slate-500">Nenhum relatório neste bimestre.</p>'}</div>`; }).join('');
  $('#histList').innerHTML = html || `<div class="rounded-lg border border-dashed border-slate-300 bg-white p-8 text-center text-sm text-slate-500">${list.length ? 'Nenhum relatório neste bimestre.' : every.length ? 'Nenhum relatório deste segmento.' : 'Nenhum relatório ainda. Envie uma planilha para gerar o primeiro.'}</div>`;
  groups.forEach(([b, a]) => { const g = $(`#histList [data-hgrp="${b}"]`), n = a.filter(e => H.sel.has(e.id)).length; if (g) g.indeterminate = n > 0 && n < a.length; });
  const visible = list.filter(e => !H.filter || e.bim === H.filter), nSel = visible.filter(e => H.sel.has(e.id)).length;
  const allCb = $('#histAll'); allCb.disabled = !visible.length; allCb.checked = visible.length > 0 && nSel === visible.length; allCb.indeterminate = nSel > 0 && nSel < visible.length;
  const del = $('#histDelSel'); del.textContent = 'Excluir selecionados (' + H.sel.size + ')'; del.disabled = !H.sel.size;
  // exportação sempre considera todos os segmentos
  const cntAll = n => every.filter(e => !n || e.bim === n).length;
  const all = $('#histExportAll'); all.textContent = 'Exportar todos (' + every.length + ')'; all.disabled = !every.length;
  const eb = $('#histExportBim'); eb.classList.toggle('hidden', !H.filter);
  if (H.filter) { eb.textContent = 'Exportar só o ' + bimLabel(H.filter) + ' (' + cntAll(H.filter) + ')'; eb.disabled = !cntAll(H.filter); }
  $('#histCount').textContent = every.length ? every.length + (every.length === 1 ? ' relatório' : ' relatórios') : '';
}

async function removeSelected() {
  const ids = [...H.sel]; if (!ids.length) return;
  const list = await Repo.listReports(), names = ids.map(id => (list.find(e => e.id === id) || {}).name).filter(Boolean);
  if (!confirm('Excluir ' + names.length + (names.length === 1 ? ' relatório' : ' relatórios') + '? As notas editadas, as marcações e a ata de cada um serão apagadas.\n\n' + names.slice(0, 8).join('\n') + (names.length > 8 ? '\n… e mais ' + (names.length - 8) : ''))) return;
  for (const id of ids) await Repo.deleteReport(id);
  if (S.reportId && ids.includes(S.reportId)) resetCurrent();
  H.sel.clear(); await histRender(); updateHistCount(); toast(names.length + (names.length === 1 ? ' relatório excluído' : ' relatórios excluídos'));
}

async function renameReport(id) {
  const list = await Repo.listReports(), e = list.find(x => x.id === id); if (!e) return;
  const n = (prompt('Novo nome do relatório:', e.name) || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  if (!n || n === e.name) return;
  if (list.some(x => x.id !== id && x.bim === e.bim && x.name.toLowerCase() === n.toLowerCase())) { toast('Já existe um relatório com esse nome neste bimestre.'); return; }
  e.name = n; e.updatedAt = Date.now(); await Repo.saveReportIndex(list);
  if (S.reportId === id) { S.reportName = n; setFileLabel(); }
  histRender();
}
async function setReportBim(id, bim) {
  const list = await Repo.listReports(), e = list.find(x => x.id === id); if (!e || !BIMS.includes(bim)) return;
  e.bim = bim; e.name = uniqueName(e.name, list.filter(x => x.id !== id), bim); e.updatedAt = Date.now(); await Repo.saveReportIndex(list);
  if (S.reportId === id) { S.bim = bim; S.reportName = e.name; setFileLabel(); }
  histRender();
}
async function removeReport(id) {
  const e = (await Repo.listReports()).find(x => x.id === id); if (!e) return;
  if (!confirm('Excluir o relatório "' + e.name + '"? As notas editadas, as marcações e a ata dele serão apagadas.')) return;
  await Repo.deleteReport(id); H.sel.delete(id);
  if (S.reportId === id) resetCurrent();
  histRender(); toast('Relatório excluído');
}

// ----- exportação (todos ou um bimestre) -----
function ataText(html) {
  const d = document.createElement('div'); d.innerHTML = sanitizeAta(html);
  return [...d.childNodes].map(n => n.textContent).join('\n').trim();
}
// Marcações em texto (e não em id), para o backup valer em outro navegador/aparelho, onde as listas têm outros ids
function portableMarks(marks) {
  const out = {}, txt = (k, ids) => (ids || []).map(id => (S.db[k].find(it => it.id === id) || {}).text).filter(Boolean);
  Object.entries(marks || {}).forEach(([key, m]) => {
    out[key] = { c: txt('causas', m.c), p: txt('provs', m.p) };
    if (m.g && Object.keys(m.g).length) out[key].g = m.g;
    if (validFinal(m.f)) out[key].f = m.f;
  });
  return out;
}
function buildExportReport(e, snap, marks, ata, fq) {   // fq: frequência do 4º bimestre (só no quinto conceito)
  const txt = (kind, ids) => (ids || []).map(id => (S.db[kind].find(it => it.id === id) || {}).text).filter(Boolean);
  const subs = snap.subjects.map((sj, i) => ({ sj, i })).filter(x => x.sj.include);
  const alunos = snap.students.map(st => {
    const m = marks[st.key] || {}, g = m.g || {}, notas = {}, editadas = {};
    subs.forEach(({ sj, i }) => {
      const orig = st.grades[i], novo = g[Core.norm(sj.full)];
      notas[sj.full] = novo !== undefined ? novo : orig;
      if (novo !== undefined && novo !== orig) editadas[sj.full] = { original: orig, novo };
    });
    const fre = st.freAn || (fq && fq.map.get(st.key)) || '';
    const fin = () => validFinal(m.f) || autoFinalFrom(subs.map(({ sj }) => Core.toNum(notas[sj.full])), toPct(fre));
    return { nome: st.name, situacao: st.situ || '', freqAnual: fre, notas, notasEditadas: editadas,
             causas: txt('causas', m.c), providencias: txt('provs', m.p), ...(e.bim === QC ? { situacaoFinal: st.status ? '' : finalLabel(fin()) } : {}) };
  });
  return { nome: e.name, bimestre: e.bim, arquivoOrigem: e.fileName || '', criadoEm: e.createdAt ? new Date(e.createdAt).toISOString() : '',
           atualizadoEm: e.updatedAt ? new Date(e.updatedAt).toISOString() : '', escola: snap.meta.escola || '', turma: snap.meta.turma || '',
           periodo: snap.meta.periodo || '', materias: subs.map(x => ({ nome: x.sj.full, sigla: x.sj.sigla })), alunos, ata: ata ? ataText(ata.html) : '',
           backup: { id: e.id, fileName: e.fileName || '', createdAt: e.createdAt || 0, updatedAt: e.updatedAt || 0,   // tudo que o app precisa para recriar o relatório (usado por "Importar backup")
                     snap: { students: snap.students, subjects: snap.subjects, meta: snap.meta || {} }, marks: portableMarks(marks), ataHtml: ata ? ata.html : '' } };
}
// Na página publicada como artefato, downloads diretos são bloqueados: usa a capacidade "downloads" (o visitante confirma).
// No arquivo HTML aberto no computador, cai no download normal. Resolve true se o arquivo foi salvo.
async function downloadBlob(blob, name) {
  try {
    const dl = window.claude && window.claude.use ? await window.claude.use('downloads') : null;
    if (dl) {
      try { await dl.save({ filename: name, data: blob }); return true; }
      catch (e) { if (!e || e.code !== 'declined') toast('Não foi possível salvar o arquivo.'); return false; }
    }
  } catch { /* sem a capacidade: segue para o download normal */ }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  return true;
}
async function exportReports(bim, full) {
  const list = (await Repo.listReports()).filter(e => !bim || e.bim === bim).sort((a, b) => a.bim - b.bim || (a.createdAt || 0) - (b.createdAt || 0));
  if (!list.length && !full) { toast('Nenhum relatório para exportar.'); return; }
  const data = [];
  for (const e of list) { const snap = await Repo.getReport(e.id); if (snap) data.push(buildExportReport(e, snap, await Repo.getMarks(e.id), await Repo.getAta(e.id), e.bim === QC ? await bim4Freq((snap.meta || {}).turma || e.turma, e.name, e.fileName) : null)); }
  const fmt = full ? 'json' : $('#histFmt').value, scope = full ? 'completo' : bim === QC ? 'quinto-conceito' : bim ? bim + 'bimestre' : 'todos', day = new Date().toISOString().slice(0, 10);
  const base = (full ? 'mapao-backup-' : 'mapao-relatorios-') + scope + '-' + day;
  if (fmt === 'json') {
    const out = { app: 'mapao-relatorio', versao: 2, exportadoEm: new Date().toISOString(), escopo: full ? 'completo' : bim ? bimLabel(bim) : 'todos', professores: S.teachers, relatorios: data,
      listas: { causas: S.db.causas.map(it => it.text), providencias: S.db.provs.map(it => it.text) } };
    if (full) { out.completo = true; out.logos = S.logos; out.preferencias = { meta: S.meta, opts: S.opts }; }
    if (!await downloadBlob(new Blob([JSON.stringify(out, null, 2)], { type: 'application/json' }), base + '.json')) return;
    if (full) { await Repo.saveBackupInfo({ last: Date.now(), snooze: 0 }); $('#backupNag').classList.add('hidden'); }
  } else {
    if (typeof XLSX === 'undefined') { toast('A biblioteca SheetJS não carregou (sem internet?).'); return; }
    const wb = XLSX.utils.book_new(), used = new Set(['resumo']);
    const val = v => Core.toNum(v) !== null ? Core.toNum(v) : v;
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
      ['Relatório', 'Bimestre', 'Escola', 'Turma', 'Período', 'Alunos', 'Notas editadas', 'Criado em', 'Atualizado em'],
      ...data.map(r => [r.nome, bimLabel(r.bimestre), r.escola, r.turma, r.periodo, r.alunos.length,
        r.alunos.reduce((a, x) => a + Object.keys(x.notasEditadas).length, 0), fmtDate(Date.parse(r.criadoEm)), fmtDate(Date.parse(r.atualizadoEm))])
    ]), 'Resumo');
    data.forEach(r => {
      let nm = ((r.bimestre === QC ? 'QC ' : r.bimestre + 'ºB ') + r.nome).replace(/[\\\/?*\[\]:]/g, ' ').trim().slice(0, 31) || 'Relatório', k = 2;
      while (used.has(nm.toLowerCase())) nm = nm.slice(0, 28) + ' ' + (k++);
      used.add(nm.toLowerCase());
      const mats = r.materias.map(m => m.nome);
      const qc = r.bimestre === QC;   // quinto conceito: "Situação final" no lugar de causas e providências
      const rows = [['Nº', 'Aluno', 'Situação', ...mats, 'Fre An(%)', 'Notas editadas', ...(qc ? ['Situação final'] : ['Causas', 'Providências'])],
        ...r.alunos.map((a, i) => [i + 1, a.nome, a.situacao, ...mats.map(m => val(a.notas[m])), a.freqAnual,
          Object.entries(a.notasEditadas).map(([m, v]) => m + ': ' + v.original + ' → ' + v.novo).join('; '), ...(qc ? [a.situacaoFinal || ''] : [a.causas.join(' | '), a.providencias.join(' | ')])])];
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), nm);
    });
    if (!await downloadBlob(new Blob([XLSX.write(wb, { type: 'array', bookType: 'xlsx' })], { type: 'application/octet-stream' }), base + '.xlsx')) return;
  }
  toast(full ? 'Backup completo salvo (' + data.length + ' relatório(s), listas, professores, logos e preferências)' : data.length + (data.length === 1 ? ' relatório exportado' : ' relatórios exportados'));
}

function cleanTeachers(o) {   // lista de professores por turma vinda de arquivo (não confiável)
  const out = {}; if (!o || typeof o !== 'object') return out;
  Object.entries(o).slice(0, 80).forEach(([k, v]) => {
    if (!/^[SA]\d[A-Z]$/.test(k) || !v || !Array.isArray(v.rows)) return;
    const rows = dedupeRows(v.rows.slice(0, 80).map(r => ({ nome: T(r && r.nome, 120), comp: T(r && r.comp, 100) })).filter(r => r.nome && r.comp));
    if (rows.length) out[k] = { label: T(v.label, 40) || k, rows };
  });
  return out;
}
// ----- importação de backup (.json) -----
// O arquivo é dado não confiável: tudo é validado, limitado e normalizado antes de entrar no armazenamento.
const T = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);
function cleanBackupReport(r) {
  const b = r && r.backup, sn = b && b.snap;
  if (!sn || !Array.isArray(sn.students) || !Array.isArray(sn.subjects) || !sn.students.length || !sn.subjects.length) return null;
  const bim = BIMS.includes(r.bimestre) ? r.bimestre : 0; if (!bim) return null;
  const subjects = sn.subjects.slice(0, 80).map(x => ({ col: Math.max(0, parseInt(x && x.col, 10) || 0), full: T(x && x.full, 80), ignored: !!(x && x.ignored),
    hasData: !!(x && x.hasData), include: !!(x && x.include), sigla: T(x && x.sigla, 12) || '?' }));
  const students = sn.students.slice(0, 600).map(x => ({ name: T(x && x.name, 120), key: T(x && x.key, 160),
    grades: subjects.map((_, i) => T(x && Array.isArray(x.grades) ? x.grades[i] : '', 12)), situ: T(x && x.situ, 40), status: T(x && x.status, 8), freAn: T(x && x.freAn, 12) }))
    .filter(x => x.name && x.key);
  if (!students.length) return null;
  const keys = new Set(students.map(x => x.key)), marks = {};
  Object.entries(b.marks && typeof b.marks === 'object' ? b.marks : {}).slice(0, 600).forEach(([k, m]) => {
    if (!keys.has(k) || !m || typeof m !== 'object') return;
    const list = a => (Array.isArray(a) ? a : []).slice(0, 99).map(t => T(t, Core.MAX_ITEM_LEN)).filter(Boolean), g = {};
    Object.entries(m.g && typeof m.g === 'object' ? m.g : {}).slice(0, 80).forEach(([sk, v]) => { const iv = Core.parseIntGrade(v); if (iv) g[T(sk, 80)] = iv; });
    marks[k] = { c: list(m.c), p: list(m.p), g, f: validFinal(m.f) };
  });
  const mt = sn.meta && typeof sn.meta === 'object' ? sn.meta : {}, ts = v => (Number.isFinite(v) && v > 0 ? v : Date.now());
  return { srcId: T(b.id, 40), name: T(r.nome, 80) || 'Relatório importado', bim, fileName: T(b.fileName, 120), createdAt: ts(b.createdAt), updatedAt: ts(b.updatedAt), marks,
    ataHtml: typeof b.ataHtml === 'string' && b.ataHtml.length < 1500000 ? b.ataHtml : '',
    snap: { students, subjects, meta: { escola: T(mt.escola, 200), turma: T(mt.turma, 200), periodo: T(mt.periodo, 200), professor: T(mt.professor, 200) } } };
}
const sameRows = (a, b) => { const k = r => Core.norm(r.nome) + '|' + Core.norm(r.comp), A = new Set(a.map(k)), B = new Set(b.map(k)); return A.size === B.size && [...A].every(x => B.has(x)); };
const editedOf = marks => Object.values(marks).reduce((a, m) => a + Object.keys(m.g || {}).length, 0);

// Modal de conflitos: para cada item que já existe, o usuário escolhe manter o antigo, substituir pelo novo ou duplicar (mesclar, nas listas de professores).
// Resolve com a lista de conflitos (cada um com .choice) ou null se cancelar. Nada é gravado antes disso.
function askImportConflicts(conflicts) {
  return new Promise(resolve => {
    let done = false; const finish = v => { if (!done) { done = true; resolve(v); } };
    const info = (n, ed, t) => `${n} aluno(s) · ${ed} nota(s) editada(s) · atualizado em ${esc(fmtDate(t)) || '—'}`;
    $('#impSub').textContent = conflicts.length + (conflicts.length === 1 ? ' item do arquivo já existe' : ' itens do arquivo já existem') + ' neste navegador. Escolha o que fazer com cada um: nada é alterado antes de você clicar em Importar.';
    $('#impList').innerHTML = conflicts.map((cf, i) => {
      const rep = cf.kind === 'report';
      const title = rep ? `Relatório “${esc(cf.ex.name)}” · ${bimLabel(cf.ex.bim)}` : `Lista de professores · ${esc(cf.t.label || cf.key)}`;
      const oldTx = rep ? info(cf.ex.students || 0, cf.ex.edited || 0, cf.ex.updatedAt) : cf.cur.rows.length + ' linha(s) · ' + new Set(cf.cur.rows.map(r => Core.norm(r.nome))).size + ' professor(es)';
      const newTx = rep ? info(cf.c.snap.students.length, editedOf(cf.c.marks), cf.c.updatedAt) : cf.t.rows.length + ' linha(s) · ' + new Set(cf.t.rows.map(r => Core.norm(r.nome))).size + ' professor(es)';
      const opt = (v, label) => `<label class="flex items-center gap-1.5"><input type="radio" name="cf-${i}" value="${v}" ${cf.choice === v ? 'checked' : ''}> ${label}</label>`;
      return `<div class="rounded-lg border border-slate-200 p-3" data-ci="${i}">
        <div class="font-semibold break-words">${title}</div>
        <div class="grid sm:grid-cols-2 gap-3 text-xs text-slate-600 mt-1">
          <div class="rounded bg-slate-50 p-2"><b>Já existe (antigo)</b><br>${oldTx}</div>
          <div class="rounded bg-indigo-50 p-2"><b>No arquivo (novo)</b><br>${newTx}</div>
        </div>
        <div class="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-sm" role="radiogroup" aria-label="Escolha para ${esc(title)}">
          ${opt('keep', 'Manter o antigo')}${opt('replace', 'Substituir pelo novo')}${rep ? opt('dup', 'Duplicar (manter os dois)') : opt('merge', 'Mesclar (juntar as duas listas)')}
        </div></div>`;
    }).join('');
    IMP.cf = conflicts; IMP.finish = finish;
    Dlg.open($('#impModal'), { sticky: true, focus: '#impOk', onOk: () => { finish(conflicts); Dlg.close($('#impModal')); }, onClose: () => finish(null) });
  });
}
const IMP = { cf: [], finish: null };

async function importBackup(file) {
  if (file.size > 25 * 1024 * 1024) throw new Error('Arquivo grande demais para um backup.');
  let data; try { data = JSON.parse(await file.text()); } catch { throw new Error('O arquivo não é um JSON válido.'); }
  if (!data || data.app !== 'mapao-relatorio' || !Array.isArray(data.relatorios)) throw new Error('Este arquivo não é um backup do Mapão. Use o formato "Backup (.json)" da exportação.');
  const all = data.relatorios.slice(0, 500), items = []; let skipped = data.relatorios.length - all.length;
  all.forEach(r => { const c = cleanBackupReport(r); c ? items.push(c) : skipped++; });
  const tch = cleanTeachers(data.professores), list = await Repo.listReports(), conflicts = [];
  // conflito = o relatório já existe (mesmo id de origem, ou mesmo nome no mesmo bimestre) / a turma já tem lista de professores diferente
  items.forEach(c => {
    const ex = list.find(e => (c.srcId && e.id === c.srcId) || (e.bim === c.bim && e.name.toLowerCase() === c.name.toLowerCase()));
    if (ex) { c.cf = { kind: 'report', c, ex, choice: 'dup' }; conflicts.push(c.cf); }
  });
  Object.entries(tch).forEach(([k, t]) => { const cur = S.teachers[k]; if (cur && !sameRows(cur.rows, t.rows)) conflicts.push({ kind: 'teacher', key: k, t, cur, choice: 'merge' }); });
  if (conflicts.length && !(await askImportConflicts(conflicts))) return { cancelled: true };

  const res = { added: 0, replaced: 0, duplicated: 0, kept: 0, skipped, full: false, teachers: 0, replacedIds: [] };
  let dbChanged = false;
  // causas/providências viajam em texto: reaproveita o item igual da lista local ou cadastra um novo (respeitando o limite)
  const idFor = (kind, text) => {
    const n = Core.norm(text); let it = S.db[kind].find(x => Core.norm(x.text) === n); if (it) return it.id;
    if (S.db[kind].length >= Core.MAX_ITEMS) return null;
    it = { id: S.db.nextId++, text }; S.db[kind].push(it); dbChanged = true; return it.id;
  };
  const remap = c => {
    const marks = {};
    Object.entries(c.marks).forEach(([k, m]) => {
      const cc = [...new Set(m.c.map(t => idFor('causas', t)).filter(v => v != null))], pp = [...new Set(m.p.map(t => idFor('provs', t)).filter(v => v != null))];
      const hasF = !!m.f;
      if (cc.length || pp.length || Object.keys(m.g).length || hasF) { marks[k] = { c: cc, p: pp }; if (Object.keys(m.g).length) marks[k].g = m.g; if (hasF) marks[k].f = m.f; }
    });
    return marks;
  };
  for (const c of items) {
    const choice = c.cf ? c.cf.choice : 'add';
    if (choice === 'keep') { res.kept++; continue; }
    const marks = remap(c), replacing = choice === 'replace';
    const id = replacing ? c.cf.ex.id : 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    let entry = replacing ? list.find(e => e.id === id) : { id, createdAt: c.createdAt };
    if (!await Repo.saveReport(id, c.snap)) { res.full = true; res.skipped++; break; }
    if (!replacing) list.push(entry);
    await Repo.saveMarks(id, marks);
    if (c.ataHtml) await Repo.saveAta(id, { html: sanitizeAta(c.ataHtml), updatedAt: Date.now() }); else if (replacing) await Repo.deleteAta(id);
    Object.assign(entry, { name: uniqueName(c.name, list.filter(e => e.id !== id), c.bim), bim: c.bim, fileName: c.fileName, students: c.snap.students.length,
      edited: editedOf(marks), turma: c.snap.meta.turma, periodo: c.snap.meta.periodo, updatedAt: c.updatedAt });
    if (replacing) { res.replaced++; res.replacedIds.push(id); } else if (choice === 'dup') res.duplicated++; else res.added++;
  }
  Object.entries(tch).forEach(([k, t]) => {
    const cf = conflicts.find(x => x.kind === 'teacher' && x.key === k), choice = cf ? cf.choice : 'replace';
    if (choice === 'keep') return;
    S.teachers[k] = choice === 'merge' ? { label: S.teachers[k].label, rows: dedupeRows([...S.teachers[k].rows, ...t.rows]) } : t;
    res.teachers++;
  });
  await Repo.saveReportIndex(list);
  const L = data.listas && typeof data.listas === 'object' ? data.listas : {};
  [['causas', L.causas], ['provs', L.providencias]].forEach(([k, arr]) => {
    (Array.isArray(arr) ? arr : []).slice(0, Core.MAX_ITEMS).forEach(t => { t = T(t, Core.MAX_ITEM_LEN); if (t) idFor(k, t); });
  });
  if (data.completo === true) {   // logos só preenchem espaços vazios; cabeçalho só campos vazios; opções de tipo igual
    const lg = data.logos && typeof data.logos === 'object' ? data.logos : {};
    ['esq', 'dir', 'selo'].forEach(k => { if (!S.logos[k] && Core.isAllowedAtaImg(lg[k])) S.logos[k] = lg[k]; });
    await Repo.saveLogos(S.logos);
    const pf = data.preferencias && typeof data.preferencias === 'object' ? data.preferencias : {};
    Object.entries(pf.meta && typeof pf.meta === 'object' ? pf.meta : {}).forEach(([k, v]) => { if (k !== 'data' && k in S.meta && !S.meta[k]) S.meta[k] = T(v, 200); });
    Object.entries(pf.opts && typeof pf.opts === 'object' ? pf.opts : {}).forEach(([k, v]) => { if (k !== 'view' && k in S.opts && typeof v === typeof S.opts[k] && (typeof v !== 'string' || v.length < 100)) S.opts[k] = v; });
    persistPrefs(); syncMetaInputs(); syncOptInputs(); applyZoom(); refresh();
  }
  if (dbChanged) { await Repo.saveDB(S.db); updateDbCount(); }
  if (res.teachers) { await Repo.saveTeachers(S.teachers); refresh(); }
  if (S.reportId && res.replacedIds.includes(S.reportId)) { const id = S.reportId; S.reportId = null; await openReport(id); }   // o relatório aberto foi substituído: recarrega
  return res;
}

// ----- rotas: #/ | #/r/<id> | #/historico -----
async function route() {
  ataFlushSave(); await flushReport();
  const h = location.hash, m = h.match(/^#\/r\/([\w-]+)$/);
  if (h === '#/historico') {
    document.body.dataset.view = 'hist';
    $('#histBack').setAttribute('href', S.reportId ? '#/r/' + S.reportId : '#/');
    await histRender(); return;
  }
  if (h === '#/inicio') {
    document.body.dataset.view = 'home';
    const back = $('#homeBack'); back.classList.toggle('hidden', !S.reportId);
    if (S.reportId) { back.querySelector('a').setAttribute('href', '#/r/' + S.reportId); back.querySelector('a').textContent = '← Voltar ao relatório “' + S.reportName + '”'; }
    return;
  }
  document.body.dataset.view = 'app';
  if (m && m[1] !== S.reportId) { try { await openReport(m[1]); } catch (e) { msg(e.message || String(e), 'error'); } }
}
// zoom (50% a 200%) só da área principal; fica salvo nas preferências
const ZOOM_MIN = 50, ZOOM_MAX = 200, ZOOM_STEP = 10;
function applyZoom() {
  const z = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(+S.opts.zoom) || 100)); S.opts.zoom = z;
  document.querySelector('main').style.setProperty('--zoom', z / 100);
  $('#zoomReset').textContent = z + '%'; $('#zoomOut').disabled = z <= ZOOM_MIN; $('#zoomIn').disabled = z >= ZOOM_MAX;
}
function bindZoom() {
  const set = z => { S.opts.zoom = z; applyZoom(); persistPrefs(); };
  $('#zoomOut').addEventListener('click', () => set((+S.opts.zoom || 100) - ZOOM_STEP));
  $('#zoomIn').addEventListener('click', () => set((+S.opts.zoom || 100) + ZOOM_STEP));
  $('#zoomReset').addEventListener('click', () => set(100));
  applyZoom();
}
function bindHist() {
  $('#sbAtas').addEventListener('toggle', () => { if ($('#sbAtas').open) renderSbAtas(); });
  $('#sbAtasList').addEventListener('click', e => { if (e.target.closest('a')) $('#sbAtas').open = false; });
  const pick = n => { H.filter = n; if (n) H.open.add(n); histRender().then(() => { const b = $(`#histPills [data-hf="${n}"]`); if (b && document.activeElement !== b && document.body.dataset.view === 'hist') b.focus(); }); };
  $('#histPills').addEventListener('click', e => { const p = e.target.closest('[data-hf]'); if (p) pick(+p.dataset.hf); });
  $('#histPills').addEventListener('keydown', e => { const p = e.target.closest('[data-hf]'); if (p && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); pick(+p.dataset.hf); } });
  $('#histList').addEventListener('click', e => {
    const acc = e.target.closest('[data-hacc]');
    if (acc) { const b = +acc.dataset.hacc, open = !H.open.has(b); open ? H.open.add(b) : H.open.delete(b);
      acc.setAttribute('aria-expanded', open); $('#hacc-' + b).hidden = !open; acc.firstElementChild.classList.toggle('rotate-90', open); return; }
    const row = e.target.closest('[data-rid]'); if (!row) return;
    if (e.target.closest('[data-hren]')) renameReport(row.dataset.rid);
    else if (e.target.closest('[data-hdel]')) removeReport(row.dataset.rid);
  });
  $('#histList').addEventListener('change', e => {
    const s = e.target.closest('[data-hbim]'); if (s) { setReportBim(s.closest('[data-rid]').dataset.rid, +s.value); return; }
    const cb = e.target.closest('[data-hsel]'); if (cb) { const id = cb.closest('[data-rid]').dataset.rid; cb.checked ? H.sel.add(id) : H.sel.delete(id); histRender(); return; }
    const g = e.target.closest('[data-hgrp]');
    if (g) { g.parentElement.nextElementSibling.querySelectorAll('[data-rid]').forEach(c => { g.checked ? H.sel.add(c.dataset.rid) : H.sel.delete(c.dataset.rid); }); histRender(); }
  });
  $('#histAll').addEventListener('change', e => { $$('#histList [data-rid]').forEach(c => { e.target.checked ? H.sel.add(c.dataset.rid) : H.sel.delete(c.dataset.rid); }); histRender(); });
  $('#histDelSel').addEventListener('click', removeSelected);
  $('#histSort').addEventListener('change', e => { S.opts.histSort = e.target.value; persistPrefs(); histRender(); });
  $('#impModal').addEventListener('change', e => { const r = e.target.closest('input[type=radio]'); if (r) IMP.cf[+r.closest('[data-ci]').dataset.ci].choice = r.value; });
  $('#impModal').addEventListener('click', e => {
    const b = e.target.closest('[data-impall]'); if (!b) return;
    IMP.cf.forEach((cf, i) => {   // "duplicar / mesclar": duplica relatórios e mescla listas de professores
      cf.choice = b.dataset.impall === 'dup' ? (cf.kind === 'report' ? 'dup' : 'merge') : b.dataset.impall;
      const rd = $(`#impList [name="cf-${i}"][value="${cf.choice}"]`); if (rd) rd.checked = true;
    });
  });
  $('#impCancel').addEventListener('click', () => Dlg.tryClose($('#impModal')));
  $('#impOk').addEventListener('click', () => { if (IMP.finish) IMP.finish(IMP.cf); Dlg.close($('#impModal')); });
  $('#histExportAll').addEventListener('click', () => exportReports(0));
  $('#btnBackupFull').addEventListener('click', () => exportReports(0, true));
  $('#histExportBim').addEventListener('click', () => exportReports(H.filter));
  $('#histImport').addEventListener('click', () => $('#histImportFile').click());
  $('#histImportFile').addEventListener('change', async e => {
    const f = e.target.files && e.target.files[0]; e.target.value = ''; if (!f) return;
    try {
      const r = await importBackup(f);
      if (r.cancelled) { toast('Importação cancelada: nada foi alterado.'); return; }
      const parts = [];
      if (r.added) parts.push(r.added + ' novo(s)');
      if (r.replaced) parts.push(r.replaced + ' substituído(s)');
      if (r.duplicated) parts.push(r.duplicated + ' duplicado(s)');
      if (r.kept) parts.push(r.kept + ' mantido(s) como estavam');
      if (r.teachers) parts.push('listas de professores de ' + r.teachers + ' turma(s)');
      if (r.skipped) parts.push(r.skipped + ' ignorado(s): backup antigo ou inválido');
      toast(r.full ? 'Armazenamento do navegador cheio: importação interrompida. ' + parts.join(' · ')
        : parts.length ? 'Importação concluída: ' + parts.join(' · ')
        : 'Nada para importar: o arquivo não tem os dados completos (exporte de novo no formato Backup .json).');
      await histRender(); updateHistCount();
    } catch (err) { toast(err.message || String(err)); }
  });
  // modal de bimestre
  const selBim = n => { B.sel = n; renderBim(); const p = $(`#bimPills [data-bim="${n}"]`); if (p) p.focus(); };
  $('#bimPills').addEventListener('click', e => { const p = e.target.closest('[data-bim]'); if (p) selBim(+p.dataset.bim); });
  $('#bimModal').addEventListener('keydown', e => {
    const p = e.target.closest('[data-bim]');
    if (p && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); selBim(+p.dataset.bim); }
    else if (/^[1-5]$/.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); selBim(+e.key); }
  });
  $('#bimCancel').addEventListener('click', () => Dlg.tryClose($('#bimModal')));
  $('#bimOk').addEventListener('click', confirmBim);
  $('#multiCancel').addEventListener('click', () => Dlg.tryClose($('#multiModal')));
  $('#multiOk').addEventListener('click', () => { if (MU.ok) MU.ok(); });
  window.addEventListener('hashchange', route);
}

const gk = sj => Core.norm(sj.full);   // chave estável da matéria para as notas editadas

function saveMarks() {
  if (!S.fileKey) return;
  const m = {};
  // g = só as notas editadas à mão (delta sobre a planilha), por matéria; as demais notas nunca são persistidas
  // f = situação final (quinto conceito) escolhida à mão; sem f, vale a automática
  S.students.forEach(st => {
    const hasG = Object.keys(st.edits).length > 0, hasF = !!st.finalMan;
    if (st.causas.length || st.provs.length || hasG || hasF) {
      m[st.key] = { c: st.causas, p: st.provs }; if (hasG) m[st.key].g = { ...st.edits }; if (hasF) m[st.key].f = st.finalMan;
    }
  });
  Repo.saveMarks(S.fileKey, m);
  if (S.reportId) syncIndex(true);   // atualiza contagem de notas editadas e data no histórico
}
function persistPrefs() { Repo.savePrefs({ meta: S.meta, opts: S.opts }); }

/* ---------- planilha de exemplo ---------- */
function demoRows() {
  let seed = 20260; const rnd = () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  const pick = a => a[Math.floor(rnd() * a.length)];
  const F = ['ANA','BRUNO','CARLOS','DANIELA','EDUARDO','FERNANDA','GABRIEL','HELENA','IGOR','JULIA','KAUAN','LARISSA','MATHEUS','NATALIA','OTAVIO','PAULA','RAFAEL','SOFIA','THIAGO','VITORIA'];
  const M = ['APARECIDA','HENRIQUE','CRISTINA','EDUARDA','VITOR','BEATRIZ','LUIZ','FERNANDA','MARIA',''];
  const P = ['DE','DA','DOS',''];
  const L = ['SILVA','SOUZA','OLIVEIRA','SANTOS','PEREIRA','LIMA','FERREIRA','RODRIGUES','ALMEIDA','NASCIMENTO','CARVALHO','GOMES','MARTINS','ARAUJO','RIBEIRO','BARBOSA'];
  const names = new Set();
  while (names.size < 38) {
    const p = pick(P);
    names.add([pick(F), pick(M), p, pick(L), rnd() > .35 ? pick(L) : ''].filter(Boolean).join(' '));
  }
  const subj = ['Língua Portuguesa','Matemática','Ciências','História','Geografia','Arte','Educação Física','Língua Inglesa','Projeto de Vida','Tecnologia e Inovação','Educação Financeira'];
  const rows = [
    ['SECRETARIA DE ESTADO DA EDUCAÇÃO DE SÃO PAULO'],
    ['Escola: E.E. Professor Exemplo'],
    ['Turma: 8º Ano B', '', 'Bimestre: 3º Bimestre'],
    [],
    ['Nº', 'ALUNO', 'RA', ...subj, 'Fre An(%)', 'Situação']
  ];
  [...names].sort().forEach((n, i) => {
    rows.push([String(i + 1), n, String(1000000 + i * 37), ...subj.map(() => (rnd() < .06 ? '' : (2.5 + rnd() * 7.5).toFixed(1))), Math.round(70 + rnd() * 30) + '%', 'ATIVO']);
  });
  rows.push([], ['Legenda: notas em escala de 0 a 10']);
  return rows;
}

/* ---------- barra lateral ---------- */
function syncMetaInputs() { $$('[data-meta]').forEach(i => { i.value = S.meta[i.dataset.meta] || ''; }); }
function syncOptInputs() {
  $$('[data-opt]').forEach(i => { const v = S.opts[optKey(i.dataset.opt)]; if (i.type === 'checkbox') i.checked = !!v; else i.value = v; });
  $$('[data-view]').forEach(b => { const on = b.dataset.view === S.opts.view; b.classList.toggle('bg-indigo-700', on); b.classList.toggle('text-white', on); });
}
function renderSubjList() {
  $('#subjList').innerHTML = S.subjects.map(s => `
    <label class="flex items-center gap-2 ${s.ignored ? 'opacity-70' : ''}">
      <input type="checkbox" data-sc="${s.i}" ${s.include ? 'checked' : ''} class="h-4 w-4 shrink-0">
      <input data-sg="${s.i}" value="${esc(s.sigla)}" maxlength="8" class="sig-in border rounded px-1 py-0.5 text-xs font-semibold">
      <span class="truncate text-xs" title="${esc(s.full)}">${esc(s.full)}${s.ignored ? ' <i class="text-slate-400">(coluna auxiliar)</i>' : !subjHasData(s) ? ' <i class="text-amber-600">(sem notas)</i>' : ''}</span>
    </label>`).join('');
}
function markDupes() {
  const cnt = {}; S.subjects.filter(s => s.include).forEach(s => { cnt[s.sigla] = (cnt[s.sigla] || 0) + 1; });
  $$('[data-sg]').forEach(i => { const s = S.subjects[+i.dataset.sg]; i.classList.toggle('sig-dup', s.include && cnt[s.sigla] > 1); });
}

/* ---------- layout A4 ---------- */
function activeSubjects() { return S.subjects.filter(s => s.include); }
const hasInactive = () => S.students.some(st => st.status);   // aluno com situação TR/NC/AB/RM/RC
// colunas calculadas (entram como as matérias: podem ser ocultadas na barra lateral)
// quinto conceito: MÉDIA e M<x têm caixas próprias (qcColAvg/qcColRed), desmarcadas por padrão; nos bimestres, colAvg/colRed
const QC_OPT = { colAvg: 'qcColAvg', colRed: 'qcColRed' };
const optKey = k => (isQC() && QC_OPT[k]) || k;
const showAvg = () => (isQC() ? S.opts.qcColAvg === true : S.opts.colAvg !== false) && activeSubjects().length > 0;
const showRed = () => (isQC() ? S.opts.qcColRed === true : S.opts.colRed !== false) && activeSubjects().length > 0;
const showFre = () => S.opts.freAn !== false && S.students.some(st => freOf(st));   // coluna Fre An(%) só existe se a planilha a trouxer
const showSit = () => S.opts.showInactive && hasInactive();   // coluna SIT só existe se inativos estiverem visíveis
const shown = () => S.students.map((st, i) => ({ st, i })).filter(x => S.opts.showInactive || !x.st.status);   // tela e A4
const rowNo = i => i + 1;   // o Nº do aluno é a posição na planilha: não muda ao ocultar os inativos

function computeLayout() {
  const nS = activeSubjects().length;
  const num = 7, sit = showSit() ? 7 : 0, fre = showFre() ? 8.5 : 0, avg = showAvg() ? 7.5 : 0, red = showRed() ? 7.5 : 0; let causa = 17, prov = 25;
  const rest = 194 - num - sit - fre - avg - red - causa - prov;
  const subj = nS ? clamp((rest - 46) / nS, 4.4, 9) : 9;
  let aluno = rest - nS * subj;
  if (aluno > 56) { const extra = aluno - 56; aluno = 56; causa += extra * .4; prov += extra * .6; }
  return { num, sit, fre, avg, red, aluno, subj, causa, prov, res: causa + prov, rowH: 5, fs: 8 };   // res: SITUAÇÃO do quinto conceito (no lugar das duas)
}
const fsFor = rowH => clamp(rowH / 0.3528 * 0.50, 5.6, 8.0);

// altura do cabeçalho: a maior sigla, escrita na vertical, tem de caber (≈0,72 em por letra em negrito/maiúsculas)
const maxSigLen = () => activeSubjects().reduce((m, s) => Math.max(m, String(s.sigla).length), Math.max(3, showAvg() ? CALC_AVG.length : 0, showRed() ? calcRed().length : 0, showFre() ? CALC_FRE.length : 0));
const CALC_AVG = 'MÉDIA', CALC_FRE = 'Freq an.';
const freMin = () => { if (isQC()) return QC_FRE_MIN; const v = parseFloat(S.opts.freMin); return Number.isFinite(v) ? v : 0; };   // frequência anual (%) abaixo da qual o valor sai em vermelho e negrito
const calcRed = () => { const m = +S.opts.media || 0; return 'M<' + (Number.isInteger(m) ? m : m.toFixed(1).replace('.', ',')); };   // ex.: "M<5"   // títulos (escritos na vertical, como as siglas das matérias)
const headHmm = fs => clamp(maxSigLen() * fs * 0.3528 * 0.72 + 2.5, 6.5, 24);
function setVars(el, L) {
  const st = el.style, f = n => (+n).toFixed(3);
  st.setProperty('--a4-row-h', f(L.rowH) + 'mm');
  st.setProperty('--a4-fs', f(L.fs) + 'pt');
  st.setProperty('--a4-head-h', f(headHmm(L.fs)) + 'mm');   // cresce conforme a maior sigla (escrita na vertical)
  st.setProperty('--a4-w-num', f(L.num) + 'mm');
  st.setProperty('--a4-w-sit', f(L.sit) + 'mm');
  st.setProperty('--a4-w-aluno', f(L.aluno) + 'mm');
  st.setProperty('--a4-w-subj', f(L.subj) + 'mm');
  st.setProperty('--a4-w-fre', f(L.fre) + 'mm');
  st.setProperty('--a4-w-avg', f(L.avg) + 'mm');
  st.setProperty('--a4-w-red', f(L.red) + 'mm');
  st.setProperty('--a4-w-causa', f(L.causa) + 'mm');
  st.setProperty('--a4-w-prov', f(L.prov) + 'mm');
  st.setProperty('--a4-w-res', f(L.res) + 'mm');
}

// Mede uma cópia invisível em modo A4. A largura é sempre a de 1 folha (todas as colunas cabem); só a altura cresce.
// Se tudo couber em 1 folha, usa a maior altura de linha possível; se não, fixa uma altura legível e deixa a tabela
// continuar nas folhas seguintes (cabeçalho repetido, linhas de aluno nunca cortadas ao meio).
const PAGE_H = A4_H - 2, HEAD_H = 6.5, MIN_ROW_H = 4.4, MAX_ROW_H = 7.5, MULTI_MAX_ROW_H = 5.5;
const pagesFor = h => { let p = Math.max(1, Math.ceil(h / PAGE_H)); return Math.max(1, Math.ceil((h + (p - 1) * HEAD_H) / PAGE_H)); };
function fit(L, html) {
  const host = $('#measure'); host.innerHTML = '';
  const m = document.createElement('div'); m.className = 'sheet a4'; m.innerHTML = html; host.appendChild(m);
  const heightAt = rowH => { setVars(m, { ...L, rowH, fs: fsFor(rowH) }); return m.offsetHeight / PX_PER_MM; };
  const pages = pagesFor(heightAt(MIN_ROW_H));
  let lo = MIN_ROW_H, hi = pages === 1 ? MAX_ROW_H : MULTI_MAX_ROW_H;
  for (let i = 0; i < 14; i++) { const mid = (lo + hi) / 2; if (pagesFor(heightAt(mid)) <= pages) lo = mid; else hi = mid; }
  host.innerHTML = '';
  return { rowH: lo, pages };
}

/* ---------- identificação do relatório: série, turma e curso (lidos do cabeçalho da planilha e do nome do arquivo) ---------- */
const SERIE_RE = /(\d)\s*[ªº°a]?\s*S[EÉ]RIE\s+([A-Z])(?![A-Za-zÀ-ú])/i;                  // "1ª SERIE B"
const CURSO_RE = /(\d{3,5})\s*-\s*(.+?)\s*-\s*(?=\d\s*[ªº°a]?\s*S[EÉ]RIE)/i;            // "4050 - ADMINISTRAÇAO - 2ª SERIE A"
function titleCasePt(t) {
  const small = new Set(['de', 'da', 'do', 'das', 'dos', 'e']);
  return t.toLowerCase().split(/\s+/).map((w, i) => i && small.has(w) ? w : w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}
function parseTurmaInfo(...texts) {
  let serie = '', turma = '', curso = null;
  texts.forEach(raw => {
    const t = String(raw || '').replace(/_/g, ' ');
    if (!serie) { const m = t.match(SERIE_RE); if (m) { serie = m[1]; turma = m[2].toUpperCase(); } }
    if (!curso) { const m = t.match(CURSO_RE); if (m) curso = { codigo: m[1], nome: titleCasePt(m[2].replace(/ÇAO/gi, 'ÇÃO').replace(/ÇOES/gi, 'ÇÕES')) }; }
  });
  return { serie, turma, curso };
}
const reportCtx = () => ({ ...parseTurmaInfo(S.meta.turma, S.fileName), bim: S.bim });
const shortName = i => i.serie ? i.serie + 'ª série ' + i.turma + (i.curso ? ' – ' + i.curso.nome : '') : '';

/* ---------- Ata do conselho ---------- */
// Texto-modelo (sem dado real de aluno nem nome de escola). O usuário preenche na folha.
// ctx (opcional): série, turma, curso e bimestre já identificados; o que não for conhecido fica em branco para preencher.
function ataDefault(ctx) {
  const c = ctx || {};
  const serie = c.serie ? esc(c.serie) : '___', turma = c.turma ? esc(c.turma) : '___', bim = c.bim === QC ? 'CONSELHO FINAL (QUINTO CONCEITO)' : (c.bim ? esc(c.bim) : '___') + 'º BIMESTRE';
  const curso = c.curso ? esc(c.curso.nome.toUpperCase()) : '______';
  return '<p class="ata-center"><strong>ATA DO CONSELHO DE CLASSE</strong></p>'
    + '<p class="ata-center"><strong>' + serie + 'ª SÉRIE ' + turma + ' — ' + bim + ' — ' + curso + '</strong></p>'
    + '<p>Aos ___ dias do mês de ______ de ______, reuniram-se nas dependências da unidade escolar a coordenação, '
    + 'o corpo docente e a equipe gestora para a realização do Conselho de Classe. Na ocasião, foram analisados o rendimento '
    + 'e a frequência da turma, bem como as providências a serem adotadas.</p>';
}

// Só um conjunto fixo de tags/atributos sobrevive. Previne XSS mesmo se o localStorage for adulterado ou a colagem escapar.
const ATA_TAGS = new Set(['P', 'BR', 'STRONG', 'B', 'EM', 'I', 'U', 'DIV', 'SPAN', 'IMG']);
function ataCleanEl(el) {
  [...el.childNodes].forEach(ch => {
    if (ch.nodeType === 1) ataCleanEl(ch);
    else if (ch.nodeType !== 3) ch.remove();   // comentários, etc.
  });
  if (el.tagName === 'IMG') {
    const src = el.getAttribute('src') || '', selo = el.classList.contains('ata-selo');
    [...el.attributes].forEach(a => el.removeAttribute(a.name));
    if (selo || !Core.isAllowedAtaImg(src)) { el.remove(); return; }   // a imagem da ata é global (S.logos.selo), não faz parte do texto salvo
    el.setAttribute('src', src);
    return;
  }
  if (!ATA_TAGS.has(el.tagName)) { el.replaceWith(...el.childNodes); return; }   // tag fora da lista: desembrulha
  const center = el.classList.contains('ata-center');                           // único alinhamento guardado: centralizado (resto é justificado)
  [...el.attributes].forEach(a => el.removeAttribute(a.name));
  if (center) el.setAttribute('class', 'ata-center');
}
function sanitizeAta(html) {
  const tpl = document.createElement('template'); tpl.innerHTML = String(html || '');
  [...tpl.content.childNodes].forEach(ch => { if (ch.nodeType === 1) ataCleanEl(ch); else if (ch.nodeType !== 3) ch.remove(); });
  return tpl.innerHTML;
}

// Lê a imagem, confere a assinatura do arquivo e regrava via canvas (descarta EXIF/GPS e limita o tamanho).
const ATA_MAX_UPLOAD = 2 * 1024 * 1024;
async function fileToDataUrl(file, maxDim, maxBytes) {
  if (file.size > ATA_MAX_UPLOAD) throw new Error('Imagem muito grande (máximo 2 MB).');
  const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  const isPng = head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47;
  const isJpg = head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
  if (!isPng && !isJpg) throw new Error('Formato não suportado. Envie PNG ou JPEG.');
  const url = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(new Error('Falha ao ler o arquivo.')); r.readAsDataURL(file); });
  const img = await new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = () => rej(new Error('Arquivo de imagem inválido.')); im.src = url; });
  if (img.width > 8000 || img.height > 8000) throw new Error('Imagem com dimensões excessivas.');
  const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
  const w = Math.max(1, Math.round(img.width * scale)), h = Math.max(1, Math.round(img.height * scale));
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
  cv.getContext('2d').drawImage(img, 0, 0, w, h);
  let out = cv.toDataURL('image/png');
  if (out.length > maxBytes) out = cv.toDataURL('image/jpeg', 0.85);   // foto grande: cai para JPEG
  return out;
}

let ataSaveT = null, ataDirty = false;
function ataSetStatus(t) { const el = $('#ataStatus'); if (el) el.textContent = t; }
function ataScheduleSave() { ataDirty = true; ataSetStatus('Editando…'); clearTimeout(ataSaveT); ataSaveT = setTimeout(ataFlushSave, 2000); }
function ataFlushSave() {
  clearTimeout(ataSaveT);
  if (!ataDirty || !S.fileKey) return;
  ataDirty = false; S.ata = sanitizeAta(S.ata);
  Repo.saveAta(S.fileKey, { html: S.ata, updatedAt: Date.now() });
  if (S.reportId) syncIndex(true);
  ataSetStatus('Salvo ✓');
}
const ataFrameEl = () => $('#sheet .ata-frame');
// parágrafos (filhos diretos do quadro) que a seleção atual toca
function ataBlocksInSelection(frame) {
  const sel = getSelection(); if (!sel.rangeCount) return [];
  const range = sel.getRangeAt(0);
  return [...frame.children].filter(el => { try { return range.intersectsNode(el); } catch { return false; } });
}
// alterna centralizado/justificado nos parágrafos selecionados (ou em todos, se nada estiver selecionado)
function ataAlign(mode) {
  const f = ataFrameEl(); if (!f) return;
  const inSel = ataBlocksInSelection(f); const targets = inSel.length ? inSel : [...f.children];
  targets.forEach(el => el.classList.toggle('ata-center', mode === 'center'));
  S.ata = sanitizeAta(f.innerHTML); ataScheduleSave(); ataSyncButtons();
}
function ataSyncButtons() {
  ['bold', 'italic', 'underline'].forEach(c => {
    const b = $(`#ataBar [data-ata-cmd="${c}"]`);
    if (b) { try { b.classList.toggle('active', document.queryCommandState(c)); } catch {} }
  });
  const f = ataFrameEl(), blocks = f ? ataBlocksInSelection(f) : [];
  const centered = blocks.length > 0 && blocks.every(el => el.classList.contains('ata-center'));
  const bc = $('#ataBar [data-ata-align="center"]'), bj = $('#ataBar [data-ata-align="justify"]');
  if (bc) bc.classList.toggle('active', centered);
  if (bj) bj.classList.toggle('active', blocks.length > 0 && !centered);
}

/* ---------- HTML do relatório ---------- */
function displayName(n) { return S.opts.caseMode === 'upper' ? n.toUpperCase() : Core.titleCase(n); }

function buildHTML(chars) {
  const act = activeSubjects(), m = S.meta, media = +S.opts.media || 0;
  const mediaTxt = media.toFixed(1).replace('.', ',');
  const low = act.map(() => 0);
  const rows = shown(), sitOn = showSit(), freOn = showFre(), avgOn = showAvg(), redOn = showRed(), qc = isQC();
  let lowAvg = 0;   // alunos com média abaixo do corte (rodapé da coluna MÉDIA)

  const body = rows.map(({ st, i }, pos) => {
    const full = displayName(st.name);
    const ab = Core.abbreviateName(full, chars, S.opts.nameMode);
    let sum = 0, cnt = 0, red = 0;   // média e nº de notas vermelhas do aluno, sobre as matérias exibidas (já com notas editadas)
    const grades = act.map((sj, k) => {
      if (st.status) return '<td class="inact">/</td>';   // aluno inativo: sem nota, traço diagonal
      const raw = st.grades[sj.i]; const n = Core.toNum(raw);
      const isLow = n !== null && n < media; if (isLow) low[k]++;
      if (n !== null) { sum += n; cnt++; if (isLow) red++; }
      return `<td class="grade ${isLow ? 'low' : ''} ${st.edits[gk(sj)] ? 'ed' : ''}" tabindex="0" data-i="${i}" data-s="${sj.i}">${esc(Core.fmtGrade(raw))}</td>`;
    }).join('');
    const sel = kind => { if (st.status) return `<td class="inact" title="Aluno inativo (${esc(st.status)})">/</td>`;   // inativo: campo bloqueado (sem +, sem clique); marcações antigas ficam guardadas mas não aparecem
      const t = Core.condense(Core.displayNums(st[kind], S.db[kind]));
      const sz = t.length > 26 ? ' vlong' : t.length > 12 ? ' long' : '';
      return `<td class="sel${t ? ' has' + sz : ''}" tabindex="0" data-kind="${kind}" data-i="${i}" title="${t ? 'Clique para editar: ' + esc(t) : 'Clique para editar'}">${t ? esc(t).replace(/,/g, ',<wbr>') : '<span class="add-hint no-print">+</span>'}</td>`; };
    const res = () => {   // quinto conceito: situação final do aluno (padrão "Aprovado(a)"); retidos em vermelho
      if (st.status) return `<td class="inact" title="Aluno inativo (${esc(st.status)})">/</td>`;
      const f = effFinal(st), t = finalLabel(f);
      return `<td class="res${f[0] === 'R' ? ' low' : ''}${t.length > 24 ? ' long' : ''}${st.finalMan ? ' man' : ''}" tabindex="0" data-res="${i}" title="${st.finalMan ? 'Escolhida pelo conselho' : 'Automática'}. Clique para alterar">${esc(t)}</td>`; };
    const avg = cnt ? sum / cnt : null, avgLow = avg !== null && avg < media; if (avgLow) lowAvg++;
    const calc = (on, inner, low) => !on ? '' : st.status ? '<td class="inact">/</td>' : `<td class="calc${low ? ' low' : ''}">${inner}</td>`;
    const calcTds = calc(avgOn, avg === null ? '-' : avg.toFixed(1).replace('.', ','), avgLow) + calc(redOn, cnt ? red : '-', red > 0);
    const sitTd = sitOn ? `<td>${esc(st.status)}</td>` : '';
    return `<tr><td>${i + 1}</td><td class="name" title="${esc(full)}"><span class="nm-full">${esc(full)}</span><span class="nm-abbr">${esc(ab)}</span></td>${sitTd}${grades}${calcTds}${freOn ? (st.status ? '<td class="inact" title="Aluno inativo">/</td>' : `<td class="fre${(toPct(freOf(st)) ?? Infinity) < freMin() ? ' lowf' : ''}">${esc(freOf(st))}</td>`) : ''}${qc ? res() : sel('causas') + sel('provs')}</tr>`;
  }).join('');

  // sigla com espaço (ex.: "AP. FILO") quebra em 2 linhas no cabeçalho
  const thSig = s => `<th class="vt" title="${esc(s.full)}"><span>${esc(s.sigla)}</span></th>`;
  const head = `<tr><th>Nº</th><th style="text-align:left;padding-left:var(--pad)">ALUNO</th>${sitOn ? '<th title="Situação do aluno">SIT</th>' : ''}${act.map(thSig).join('')}${avgOn ? `<th class="vt" title="Média das notas do aluno"><span>${CALC_AVG}</span></th>` : ''}${redOn ? `<th class="vt" title="Número de notas vermelhas"><span>${esc(calcRed())}</span></th>` : ''}${freOn ? '<th class="vt" title="Frequência anual (%)"><span>' + CALC_FRE + '</span></th>' : ''}${qc ? '<th class="long">SITUAÇÃO</th>' : '<th class="long">CAUSAS</th><th class="long">PROVIDÊNCIAS</th>'}</tr>`;
  const foot = S.opts.totals ? `<tfoot><tr><td colspan="${sitOn ? 3 : 2}" style="text-align:left">Abaixo da média (&lt; ${mediaTxt})</td>${low.map(n => `<td>${n}</td>`).join('')}${avgOn ? `<td>${lowAvg}</td>` : ''}${redOn ? '<td></td>' : ''}<td colspan="${(freOn ? 1 : 0) + (qc ? 1 : 2)}">${rows.length} alunos</td></tr></tfoot>` : '';
  const cols = `<colgroup><col class="c-num"><col class="c-aluno">${sitOn ? '<col class="c-sit">' : ''}${act.map(() => '<col class="c-subj">').join('')}${avgOn ? '<col class="c-avg">' : ''}${redOn ? '<col class="c-red">' : ''}${freOn ? '<col class="c-fre">' : ''}${qc ? '<col class="c-res">' : '<col class="c-causa"><col class="c-prov">'}</colgroup>`;
  const usedSt = [...new Set(rows.map(x => x.st.status).filter(Boolean))];
  const stLegend = usedSt.length ? usedSt.map(c => `<span><b>${c}</b> = ${Core.STATUS_LABEL[c]}</span>`).join('') + `<span><b>/</b> = aluno inativo (sem nota, frequência${qc ? ' ou situação' : ', causas ou providências'})</span>` : '';
  const finTally = qc ? FINAL.map(([k, t]) => [t, rows.filter(({ st }) => !st.status && effFinal(st) === k).length]).filter(([, n]) => n) : [];   // resumo das situações (ativos exibidos)

  const fld = (l, v, k) => `<span class="rp-f"><b>${l}:</b> <span class="rp-v"${k ? ` data-hmeta="${k}" contenteditable="true" role="textbox" spellcheck="false" aria-label="${l}" title="Clique para editar"` : ''}>${v ? esc(v) : '&nbsp;'}</span></span>`;
  const used = k => { const u = new Set(); rows.forEach(({ st }) => { if (!st.status) st[k].forEach(n => u.add(n)); }); return u; };   // inativos não entram na legenda "somente os usados"
  const col = (k, title) => {
    const u = used(k); let items = S.db[k].map((it, i) => ({ ...it, num: i + 1 })); if (S.opts.legend === 'used') items = items.filter(it => u.has(it.id));
    return `<div><div class="lg-h">${title}</div>${items.length ? items.map(it => `<div><b>${it.num}</b> – ${esc(it.text)}</div>`).join('') : '<div>—</div>'}</div>`;
  };

  const logoSlot = (side, src) => `<div class="ata-logo-slot" data-logo="${side}">${
    src ? `<img src="${src}" alt="Logo ${side === 'esq' ? 'esquerda' : 'direita'}"><button type="button" class="ata-logo-x no-print" data-logo-del="${side}" title="Remover logo" aria-label="Remover logo">×</button>`
        : `<button type="button" class="ata-logo-add no-print" data-logo-add="${side}">+ Enviar logo</button>`
  }</div>`;
  const logosHtml = `<div class="ata-logos">${logoSlot('esq', S.logos.esq)}${logoSlot('dir', S.logos.dir)}</div>`;
  const seloHtml = `<div class="ata-selo-slot">${S.logos.selo
    ? `<img class="ata-selo" src="${S.logos.selo}" alt="Imagem da ata"><button type="button" class="ata-logo-x no-print" data-logo-del="selo" title="Remover imagem" aria-label="Remover imagem da ata">×</button>`
    : `<button type="button" class="ata-logo-add no-print" data-logo-add="selo">+ Enviar imagem</button>`}</div>`;
  const ataHtml = `<div class="ata-box">${seloHtml}<div class="ata-frame" contenteditable="true" role="textbox" aria-multiline="true" aria-label="Ata do conselho" spellcheck="true">${S.ata || ''}</div></div>`;

  return `
    ${logosHtml}${ataHtml}
    <div class="rp-head">
      <div class="rp-gov">GOVERNO DO ESTADO DE SÃO PAULO — SECRETARIA DA EDUCAÇÃO</div>
      <div class="rp-title">RELATÓRIO DE RENDIMENTO ESCOLAR</div>
      <div class="rp-line rp-l1">${fld('Escola', m.escola, 'escola')}${fld('Turma', m.turma, 'turma')}</div>
      <div class="rp-line rp-l2">${fld('Período', m.periodo, 'periodo')}${fld('Professor(a) representante', m.professor, 'professor')}${fld('Emissão', m.data)}</div>
    </div>
    <table>${cols}<thead>${head}</thead><tbody>${body}</tbody>${foot}</table>
    <div class="legend">
      <div class="lg-sig">${act.map(s => `<span><b>${esc(s.sigla)}</b> = ${esc(s.full)}</span>`).join('')}${avgOn ? `<span><b>${CALC_AVG}</b> = média das notas exibidas do aluno</span>` : ''}${redOn ? `<span><b>${esc(calcRed())}</b> = nº de notas abaixo de ${mediaTxt}</span>` : ''}${freOn ? `<span><b>${CALC_FRE}</b> = frequência anual (%)${qc && S.bim4 ? ', do 4º bimestre' : ''}; em vermelho abaixo de ${freMin()}%</span>` : ''}</div>
      ${stLegend ? `<div class="lg-sig">${stLegend}</div>` : ''}
      ${qc ? `<div class="lg-sig"><span><b>SITUAÇÃO</b> = resultado final do Conselho (quinto conceito). Automática: frequência &lt; ${QC_FRE_MIN}% = retido por frequência; alguma nota &lt; ${QC_NOTA_MIN} = aprovado pelo conselho; demais = aprovado.</span>${finTally.map(([t, n]) => `<span>${esc(t)}: <b>${n}</b></span>`).join('') || '<span>—</span>'}</div>`
           : `<div class="lg-cols">${col('causas', 'CAUSAS')}${col('provs', 'PROVIDÊNCIAS')}</div>`}
      <div class="lg-note">Notas inferiores a ${mediaTxt} destacadas em vermelho.${rows.some(({ st }) => !st.status && Object.keys(st.edits).length) ? ' <span class="hl-note">Notas com fundo laranja foram alteradas manualmente.</span>' : ''}</div>
    </div>`;
}

/* ---------- professores por turma → folha de assinaturas ---------- */
const CLASS_SERIE_RE = /(\d)\s*[ªº°o]?\s*S[EÉ]RIE\s+([A-Z])(?![A-Za-zÀ-ú])/i;
const CLASS_ANO_RE   = /(\d)\s*[ªº°o]?\s*ANO\s+([A-Z])(?![A-Za-zÀ-ú])/i;
// "1ª SERIE B INTEGRAL…" -> { key: 'S1B', label: '1ª série B' }; "6º Ano A" -> { key: 'A6A', label: '6º ano A' }
function classOf(...texts) {
  for (const raw of texts) {
    const t = String(raw || '').replace(/_/g, ' ');
    let m = t.match(CLASS_SERIE_RE); if (m) return { key: 'S' + m[1] + m[2].toUpperCase(), label: m[1] + 'ª série ' + m[2].toUpperCase() };
    m = t.match(CLASS_ANO_RE); if (m) return { key: 'A' + m[1] + m[2].toUpperCase(), label: m[1] + 'º ano ' + m[2].toUpperCase() };
  }
  return null;
}
const currentClass = () => (S.reportId ? classOf(S.meta.turma, S.fileName) : null);

// "* Nome — Componente" (ou "Nome - Componente"); null se a linha não tiver esse formato
function parseTeacherLine(line) {
  const t = String(line).replace(/\*\*/g, '').replace(/^\s*(?:[*\-•]\s+|\d+[.)]\s+)/, '').replace(/\s+/g, ' ').trim();
  const m = t.match(/^(.+?)\s+[—–]\s+(.+)$/) || t.match(/^(.+?)\s+-\s+(.+)$/);
  return m ? { nome: m[1].trim().slice(0, 120), comp: m[2].trim().slice(0, 100) } : null;
}
function dedupeRows(rows) {   // linhas idênticas (mesmo professor e componente) contam uma vez
  const seen = new Set();
  return rows.filter(r => { const k = Core.norm(r.nome) + '|' + Core.norm(r.comp); if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, 80);
}
// texto do editor -> linhas válidas + números das linhas com formato inválido
function parseTeacherText(text) {
  const rows = [], bad = [];
  String(text).split(/\r?\n/).forEach((ln, i) => { if (!ln.trim()) return; const r = parseTeacherLine(ln); r ? rows.push(r) : bad.push(i + 1); });
  return { rows: dedupeRows(rows), bad };
}
// arquivo (.md/.txt) com vários títulos de turma; linhas antes de qualquer título (lista solta) vão em "loose"
function parseTeacherFile(text) {
  const classes = {}, loose = []; let cur = null, nClasses = 0;
  String(text).split(/\r?\n/).forEach(raw => {
    const ln = raw.trim(); if (!ln) return;
    if (/^#/.test(ln)) {
      const c = classOf(ln.replace(/^#+\s*/, '').replace(/\*\*/g, ''));
      cur = c ? (classes[c.key] || (nClasses++ < 80 ? (classes[c.key] = { label: c.label, rows: [] }) : null)) : null; return;
    }
    const r = parseTeacherLine(ln); if (!r) return;
    (cur ? cur.rows : (nClasses ? [] : loose)).push(r);
  });
  Object.values(classes).forEach(c => { c.rows = dedupeRows(c.rows); });
  Object.keys(classes).forEach(k => { if (!classes[k].rows.length) delete classes[k]; });
  return { classes, loose: dedupeRows(loose) };
}
const cmpPt = (a, b) => a.localeCompare(b, 'pt-BR', { sensitivity: 'base' });
function signRows() {
  const c = currentClass(), t = c && S.teachers[c.key];
  return t ? t.rows.slice().sort((a, b) => cmpPt(a.nome, b.nome) || cmpPt(a.comp, b.comp)) : [];
}
function renderSign() {
  const el = $('#signPage'), rows = S.opts.sign !== false ? signRows() : [];
  el.hidden = !rows.length;
  if (!rows.length) { el.innerHTML = ''; return 0; }
  const logos = (S.logos.esq || S.logos.dir)
    ? `<div class="sp-logos"><div>${S.logos.esq ? `<img src="${S.logos.esq}" alt="">` : ''}</div><div>${S.logos.dir ? `<img src="${S.logos.dir}" alt="">` : ''}</div></div>` : '';
  el.innerHTML = `${logos}
    <p class="sp-text">Nada mais havendo a ser tratado, encerrou-se esta ata que segue assinada pelos presentes.</p>
    <table class="sp-table"><colgroup><col style="width:36%"><col style="width:32%"><col style="width:32%"></colgroup>
      <thead><tr><th>NOME DO PROFESSOR</th><th>COMPONENTE CURRICULAR</th><th>ASSINATURA</th></tr></thead>
      <tbody>${rows.map(r => `<tr><td>${esc(r.nome)}</td><td>${esc(r.comp)}</td><td></td></tr>`).join('')}</tbody></table>
    <div class="sp-sign"><div><div class="ln"></div>DIRETOR</div><div><div class="ln"></div>VICE-DIRETOR</div><div><div class="ln"></div>CGPG</div></div>`;
  return rows.length;
}
function updateTeachersUI() {
  const c = currentClass(), t = c && S.teachers[c.key], st = $('#tchStatus');
  st.textContent = !S.reportId ? 'Abra um relatório para usar a lista de professores da turma.'
    : !c ? 'Não identifiquei a turma deste relatório (série e letra).'
    : t ? 'Turma ' + c.label + ': ' + t.rows.length + ' linha(s) · ' + new Set(t.rows.map(r => Core.norm(r.nome))).size + ' professor(es)'
    : 'Turma ' + c.label + ': nenhuma lista cadastrada.';
}

// ----- editor (semelhante ao das causas e providências) -----
const TM = { sel: '', drafts: {}, labels: {} };
const rowsToText = rows => rows.map(r => r.nome + ' — ' + r.comp).join('\n');
const tchStored = k => rowsToText((S.teachers[k] && S.teachers[k].rows) || []);
const tchDraftOf = k => (k in TM.drafts ? TM.drafts[k] : tchStored(k));
function renderTchSelect() {
  const keys = Object.keys(TM.labels).sort((a, b) => TM.labels[a].localeCompare(TM.labels[b], 'pt-BR', { numeric: true }));
  $('#tClass').innerHTML = keys.map(k => `<option value="${esc(k)}" ${k === TM.sel ? 'selected' : ''}>${esc(TM.labels[k])}</option>`).join('') + '<option value="__new">+ Outra turma…</option>';
}
function loadTchSel() { $('#tTa').value = TM.sel ? tchDraftOf(TM.sel) : ''; $('#tErr').textContent = ''; updateTchCount(); }
function updateTchCount() { const r = parseTeacherText($('#tTa').value); $('#tCount').textContent = r.rows.length + ' linha(s) válida(s)'; }
const tchDirty = () => { if (TM.sel) TM.drafts[TM.sel] = $('#tTa').value; return Object.keys(TM.drafts).some(k => TM.drafts[k].trim() !== tchStored(k).trim()); };

function openTeachers() {
  const cc = currentClass();
  TM.drafts = {}; TM.labels = {};
  Object.entries(S.teachers).forEach(([k, t]) => { TM.labels[k] = t.label; });
  if (cc && !TM.labels[cc.key]) TM.labels[cc.key] = cc.label;
  TM.sel = cc ? cc.key : (Object.keys(TM.labels)[0] || '');
  renderTchSelect(); loadTchSel();
  Dlg.open($('#tchModal'), { onOk: saveTeachers, sticky: true, focus: '#tTa',
    canClose: () => !tchDirty() || confirm('Descartar as alterações feitas na lista de professores?') });
}
function saveTeachers() {
  if (!Dlg.top() || Dlg.top().el.id !== 'tchModal') return;
  if (TM.sel) TM.drafts[TM.sel] = $('#tTa').value;
  const next = { ...S.teachers };
  for (const [k, text] of Object.entries(TM.drafts)) {
    if (text.trim() === tchStored(k).trim()) continue;
    const { rows, bad } = parseTeacherText(text);
    if (bad.length) {   // mostra a turma com erro e não salva nada
      TM.sel = k; renderTchSelect(); $('#tTa').value = text;
      $('#tErr').textContent = 'Linha ' + bad.slice(0, 4).join(', ') + (bad.length > 4 ? '…' : '') + ' sem o formato Nome — Componente (' + TM.labels[k] + ').'; return;
    }
    if (rows.length) next[k] = { label: TM.labels[k], rows }; else delete next[k];
  }
  S.teachers = next; Repo.saveTeachers(S.teachers);
  Dlg.close($('#tchModal')); refresh(); toast('Professores salvos');
}
async function importTeachers(file) {
  if (file.size > 2 * 1024 * 1024) throw new Error('Arquivo grande demais para uma lista de professores.');
  const { classes, loose } = parseTeacherFile(await file.text()), cc = currentClass();
  if (!Object.keys(classes).length && loose.length) {   // lista sem títulos: vale para a turma deste relatório
    if (!cc) throw new Error('O arquivo não tem títulos de turma e não identifiquei a turma deste relatório.');
    classes[cc.key] = { label: cc.label, rows: loose };
  }
  const keys = Object.keys(classes);
  if (!keys.length) throw new Error('Não encontrei professores no arquivo. Use linhas no formato "Nome — Componente".');
  const over = keys.filter(k => S.teachers[k]);
  if (over.length && !confirm('Substituir a lista de ' + over.length + ' turma(s) que já têm professores cadastrados?')) return;
  keys.forEach(k => { S.teachers[k] = classes[k]; });
  await Repo.saveTeachers(S.teachers); refresh();
  const n = keys.reduce((a, k) => a + classes[k].rows.length, 0);
  toast(keys.length + ' turma(s) e ' + n + ' linha(s) importadas' + (cc ? (classes[cc.key] ? ' · turma ' + cc.label + ' carregada' : ' · o arquivo não tem a turma ' + cc.label) : ''));
}
const tchToMd = () => {
  const keys = Object.keys(S.teachers).sort((a, b) => S.teachers[a].label.localeCompare(S.teachers[b].label, 'pt-BR', { numeric: true }));
  return '# Lista de Professores por Turma\n\n' + keys.map(k => '## **' + S.teachers[k].label + '**\n' + S.teachers[k].rows.map(r => '* ' + r.nome + ' — ' + r.comp).join('\n')).join('\n\n') + '\n';
};
async function exportTeachersMd() {
  if (!Object.keys(S.teachers).length) { toast('Nenhum professor para exportar.'); return; }
  if (await downloadBlob(new Blob([tchToMd()], { type: 'text/markdown' }), 'professores.md')) toast('Professores exportados');
}
async function exportListsMd() {
  const md = (t, k) => '# ' + t + '\n\n' + S.db[k].map(it => '- ' + it.text).join('\n') + '\n';
  if (!await downloadBlob(new Blob([md('Causas', 'causas')], { type: 'text/markdown' }), 'causas.md')) return;
  if (await downloadBlob(new Blob([md('Providências', 'provs')], { type: 'text/markdown' }), 'providencias.md')) toast('Causas e providências exportadas');
}
async function seedTeachersLater() {
  S.teachers = await Repo.getTeachers();
  await seedTeachers();
}
async function seedTeachers() {   // 1ª abertura sem nada salvo: lê professores/professores.md; depois vale a edição local
  try {
    if (localStorage.getItem('mapao.teachers.seed.v1') !== null) return;
    if (Object.keys(S.teachers).length) { localStorage.setItem('mapao.teachers.seed.v1', '1'); return; }
    const { classes } = parseTeacherFile(await fetchText(DEFAULT_FILES.teachers));
    if (!Object.keys(classes).length) return;
    S.teachers = classes;
    if (await Repo.saveTeachers(S.teachers)) localStorage.setItem('mapao.teachers.seed.v1', '1');
  } catch { /* sem o arquivo: tenta de novo no próximo load */ }
}
async function restoreTeachers() {
  if (!confirm('Substituir TODAS as listas de professores pelo conteúdo de professores/professores.md? As edições locais serão perdidas.')) return;
  try {
    const { classes } = parseTeacherFile(await fetchText(DEFAULT_FILES.teachers));
    if (!Object.keys(classes).length) throw new Error('vazio');
    S.teachers = classes; await Repo.saveTeachers(S.teachers); refresh(); toast('Professores restaurados do arquivo');
  } catch { toast('Não foi possível ler professores/professores.md.'); }
}
function bindTeachers() {
  $('#btnTchExport').addEventListener('click', exportTeachersMd);
  $('#btnTchRestore').addEventListener('click', restoreTeachers);
  $('#btnExportLists').addEventListener('click', exportListsMd);
  $('#btnTch').addEventListener('click', openTeachers);
  $('#btnTchImport').addEventListener('click', () => $('#tchFile').click());
  $('#tchFile').addEventListener('change', async e => {
    const f = e.target.files && e.target.files[0]; e.target.value = ''; if (!f) return;
    try { await importTeachers(f); } catch (err) { toast(err.message || String(err)); }
  });
  $('#tTa').addEventListener('input', () => { if (TM.sel) TM.drafts[TM.sel] = $('#tTa').value; $('#tErr').textContent = ''; updateTchCount(); });
  $('#tClass').addEventListener('change', e => {
    if (TM.sel) TM.drafts[TM.sel] = $('#tTa').value;
    if (e.target.value === '__new') {
      const c = classOf(prompt('Qual turma? (ex.: 2ª série C ou 6º ano A)') || '');
      if (c) { TM.labels[c.key] = TM.labels[c.key] || c.label; TM.sel = c.key; }   // turma inválida: mantém a seleção atual
    } else TM.sel = e.target.value;
    renderTchSelect(); loadTchSel(); $('#tTa').focus();
  });
  $('#tCancel').addEventListener('click', () => Dlg.tryClose($('#tchModal')));
  $('#tOk').addEventListener('click', saveTeachers);
}

/* ---------- renderização ---------- */
let rafId;
function scheduleRefresh() { cancelAnimationFrame(rafId); rafId = requestAnimationFrame(refresh); }

function refresh() {
  updateDbCount(); updateInactCount(); updateTeachersUI();
  const has = S.students.length > 0;
  $('#empty').classList.toggle('hidden', has);
  $('#paperWrap').classList.toggle('hidden', !has);
  $('#btnPrint').disabled = !has;
  if (!has) return;

  $$('[data-opt="colAvg"], [data-opt="colRed"]').forEach(i => { const v = S.opts[optKey(i.dataset.opt)]; i.checked = isQC() ? v === true : v !== false; });   // a caixa reflete a opção do tipo de relatório aberto
  const L = computeLayout();
  const cls = S.opts.view === 'a4' ? 'a4' : 'fluid';
  const paper = $('#paper'), sheet = $('#sheet');
  paper.className = 'paper ' + cls;
  sheet.className = 'sheet ' + cls + (S.opts.nameMode === 'always' ? ' force-abbr' : '') + (S.opts.printHL ? ' print-hl' : '');

  let signN = 0;
  const { rowH, pages } = fit(L, buildHTML(30));
  L.rowH = rowH; L.fs = fsFor(rowH);
  const charW = L.fs * 0.3528 * (S.opts.caseMode === 'upper' ? 0.72 : 0.56);   // folga p/ o nome não ser cortado na borda
  const chars = Math.floor((L.aluno - 1.6) / charW);

  sheet.innerHTML = buildHTML(chars);
  setVars(sheet, L);
  signN = renderSign() ? 1 : 0;
  // fluido: largura total = soma das colunas (px, iguais às variáveis --w-* do CSS); passando da tela, aparece a rolagem horizontal
  sheet.style.setProperty('--fl-head-h', Math.round(maxSigLen() * 14 * 0.72 + 14) + 'px');   // visualização fluida (fonte de 14px)
  sheet.style.setProperty('--tbl-w', (44 + (L.sit ? 52 : 0) + 260 + activeSubjects().length * 64 + (L.avg ? 56 : 0) + (L.red ? 56 : 0) + (L.fre ? 56 : 0) + 140 + 170) + 'px');
  S.layout = L;
  markDupes();

  if (!activeSubjects().length) msg('Selecione ao menos uma matéria na barra lateral.', 'warn');
  else if (pages + signN > 1) msg('O relatório ocupa ' + (pages + signN) + ' folhas A4' + (signN ? ' (a última é a de assinaturas)' : '') + (pages > 1 ? ': todas as colunas cabem na largura de uma folha e a tabela continua nas seguintes, com o cabeçalho repetido.' : '.'), 'info');
  else if ($('#msg').textContent.startsWith('Selecione') || $('#msg').textContent.startsWith('O relatório ocupa')) msg('');
}

/* ---------- diálogos (abrir/fechar/Esc/Ctrl+Enter/foco), compartilhado pelos modais ---------- */
const FOCUSABLE = 'button:not([disabled]),[href],input:not([disabled]),textarea:not([disabled]),select:not([disabled]),[tabindex]:not([tabindex="-1"])';
const Dlg = {
  stack: [],
  top() { return this.stack[this.stack.length - 1]; },
  // opts: onOk (Ctrl+Enter), onClose, canClose() -> false bloqueia, sticky (clique no fundo não fecha), focus (seletor), refocus() -> elemento
  open(el, opts = {}) {
    this.stack.push({ el, opener: document.activeElement, ...opts });
    el.classList.remove('hidden'); el.classList.add('flex');
    (opts.focus && el.querySelector(opts.focus) || el.querySelector(FOCUSABLE) || el).focus();
  },
  close(el) {
    const i = this.stack.findIndex(d => d.el === el); if (i < 0) return;
    const [d] = this.stack.splice(i, 1);
    el.classList.add('hidden'); el.classList.remove('flex');
    if (d.onClose) d.onClose();
    const back = d.refocus && d.refocus();
    const target = back || (d.opener && d.opener.isConnected ? d.opener : null);
    if (target) target.focus();
  },
  tryClose(el) { const d = this.stack.find(x => x.el === el); if (d && d.canClose && !d.canClose()) return; this.close(el); }
};

/* ---------- quinto conceito: situação final do aluno ---------- */
const R = { i: -1 };
function openResModal(i) {
  const st = S.students[i]; if (!st || st.status) return;
  R.i = i;
  $('#resTitle').textContent = '#' + rowNo(i) + ' · ' + displayName(st.name);
  const cur = effFinal(st), auto = autoFinal(st);
  $('#resPills').innerHTML = FINAL.map(([k, t], n) => `<div class="pill ${cur === k ? 'on' : ''}" role="radio" aria-checked="${cur === k}" tabindex="0" data-fin="${k}"><span class="pn">${n + 1}</span><span>${esc(t)}${k === auto ? ' <i class="text-xs opacity-75">(automática)</i>' : ''}</span></div>`).join('');
  Dlg.open($('#resModal'), { onClose: () => { R.i = -1; }, focus: '.pill.on', refocus: () => $(`#sheet td.res[data-res="${i}"]`) });
}
function setFinal(k) {
  const st = S.students[R.i]; if (!st) return;
  k = finalOf(k); st.finalMan = k === autoFinal(st) ? '' : k;   // escolher a automática destrava: volta a seguir notas e frequência
  saveMarks(); refresh();   // redesenha antes de fechar: o foco volta para a célula nova
  Dlg.close($('#resModal'));
}

/* ---------- modal de marcação por aluno ---------- */
const M = { i: -1, focus: 'causas', sel: { causas: new Set(), provs: new Set() } };
const KIND_LABEL = { causas: 'Causas', provs: 'Providências' };
const KINDS = ['causas', 'provs'];

// Um único modal com as duas listas; kind = parte que recebe o foco (a célula clicada)
function openModal(kind, i) {
  const st = S.students[i];
  M.i = i; M.focus = kind; M.sel = { causas: new Set(st.causas), provs: new Set(st.provs) };
  $('#mTitle').textContent = '#' + rowNo(i) + ' · ' + displayName(st.name);
  renderModal();
  Dlg.open($('#modal'), { onOk: confirmModal, onClose: () => { M.i = -1; }, focus: `[data-msec="${kind}"] .pill, [data-msec="${kind}"] button`,
    refocus: () => $(`#sheet td.sel[data-kind="${kind}"][data-i="${i}"]`) });
}
const closeModal = () => Dlg.tryClose($('#modal'));

function suggestedProvs() {   // ids das providências sugeridas para as causas marcadas no modal
  const want = new Set();
  S.db.causas.forEach(c => { if (M.sel.causas.has(c.id)) (DEFAULT_LISTS.sugg[Core.norm(c.text)] || []).forEach(t => want.add(t)); });
  return new Set(S.db.provs.filter(p => want.has(Core.norm(p.text))).map(p => p.id));
}
function renderModal() {
  KINDS.forEach(k => {
    const items = S.db[k], sel = M.sel[k], sug = k === 'provs' ? suggestedProvs() : new Set();
    $('#mPills-' + k).innerHTML = items.length ? items.map((it, i) => `
      <div class="pill ${sel.has(it.id) ? 'on' : ''} ${sug.has(it.id) ? 'sug' : ''}" role="button" tabindex="0" aria-pressed="${sel.has(it.id)}" data-kind="${k}" data-id="${it.id}">
        <span class="pn">${i + 1}</span><span>${esc(it.text)}</span>
      </div>`).join('')
      : `<div class="w-full rounded-lg border border-dashed border-slate-300 bg-slate-50 p-4 text-sm text-slate-600">
      Ainda não há ${k === 'causas' ? 'causas' : 'providências'} cadastradas.
      <button type="button" data-open-editor="current" class="text-indigo-700 font-semibold hover:underline">Cadastrar agora…</button></div>`;
    $('#mSum-' + k).textContent = sel.size ? sel.size + ' selecionado(s): ' + Core.condense(Core.displayNums([...sel], items)) : 'Nenhum item selecionado';
  });
  renderSug();
}

function renderSug() {
  const ids = [...suggestedProvs()].filter(id => !M.sel.provs.has(id)), box = $('#mSug');
  box.classList.toggle('hidden', !ids.length);
  $('#mSugN').textContent = ids.map(id => S.db.provs.find(p => p.id === id).text.replace(/\.$/, '')).join(' · ');
}
function toggleSel(kind, id) { const s = M.sel[kind]; s.has(id) ? s.delete(id) : s.add(id); renderModal(); }

function confirmModal() {
  const st = S.students[M.i];
  KINDS.forEach(k => { st[k] = S.db[k].filter(it => M.sel[k].has(it.id)).map(it => it.id); });   // na ordem da lista
  saveMarks(); Dlg.close($('#modal')); refresh();
}

// matérias marcadas para aparecer mas sem nenhuma nota digitada
const subjHasData = s => S.students.some(st => { const g = Core.clean(st.grades[s.i]); return g !== '' && g !== '-'; });
// Ao gerar um relatório: sempre mostra os dados para conferência; ao reabrir pelo histórico: só se houver matérias sem digitação
function showReportModal(isNew) {
  const empty = S.subjects.filter(s => s.include && !subjHasData(s));
  if (!isNew && !empty.length) return;
  const info = parseTurmaInfo(S.meta.turma, S.fileName), ativos = S.students.filter(st => !st.status).length;
  const rows = [['Escola', S.meta.escola], ['Série', info.serie ? info.serie + 'ª série' : ''], ['Turma', info.turma]];
  if (info.curso) rows.push(['Curso', info.curso.codigo + ' – ' + info.curso.nome]);
  rows.push(['Bimestre', S.bim ? bimLabel(S.bim) : ''], ['Período', S.meta.periodo], ['Arquivo', S.fileName],
            ['Alunos', S.students.length + ' (' + ativos + ' ativos)'], ['Matérias', S.subjects.filter(s => s.include).length + ' exibidas']);
  $('#repKicker').textContent = isNew ? 'Relatório gerado' : 'Relatório aberto';
  $('#warnTitle').textContent = isNew ? 'Confirme os dados do relatório' : S.reportName;
  $('#repData').innerHTML = rows.map(([k, v]) => `<dt class="text-slate-500">${k}</dt><dd class="font-medium break-words">${v ? esc(v) : '—'}</dd>`).join('');
  $('#warnBox').classList.toggle('hidden', !empty.length);
  $('#warnList').innerHTML = empty.map((s, k) => `<div class="font-semibold">${esc(s.full)}${k === empty.length - 1 ? '.' : ','}</div>`).join('');
  Dlg.open($('#warnModal'), { focus: '#warnOk' });
}

// Pendências: por relatório salvo, as matérias exibidas que não têm nenhuma nota (nem digitada à mão), com o(s) professor(es).
// Abre sozinho ao iniciar (só se houver pendência) e pelo botão "Conferir pendências" da barra lateral (sempre).
const PEND = { groups: [] };
async function findPendencies() {
  const groups = [];
  const list = (await Repo.listReports()).sort((x, y) => (x.bim || 9) - (y.bim || 9) || SEG_ORD[segOf(x)] - SEG_ORD[segOf(y)] || cmpNat(x.name, y.name));
  for (const e of list) {
    const snap = await Repo.getReport(e.id);
    if (!snap || !Array.isArray(snap.students) || !Array.isArray(snap.subjects)) continue;
    const edited = new Set();
    Object.values(await Repo.getMarks(e.id)).forEach(m => Object.keys(m && m.g && typeof m.g === 'object' ? m.g : {}).forEach(k => edited.add(k)));
    const empty = snap.subjects.filter((s, i) => s.include && !edited.has(Core.norm(s.full)) &&
      !snap.students.some(st => { const g = Core.clean((st.grades || [])[i]); return g !== '' && g !== '-'; }));
    if (empty.length) {
      const c = classOf(snap.meta && snap.meta.turma, e.fileName), rows = (c && S.teachers[c.key] && S.teachers[c.key].rows) || [];
      const lines = empty.map(s => {   // matéria + professor(es) da turma que dão esse componente
        const n = Core.norm(s.full), hit = rows.filter(r => { const k = Core.norm(r.comp); return k === n || n.includes(k) || k.includes(n); });
        return { mat: s.full, profs: [...new Set(hit.map(r => r.nome))] };
      });
      groups.push({ e, seg: segOf(e), lines });
    }
  }
  return groups;
}
function renderPendencies() {
  renderSegGroups();
  const all = PEND.groups, shown = all.filter(g => curSeg() === 'all' || g.seg === curSeg());
  const nMat = shown.reduce((a, g) => a + g.lines.length, 0);
  $('#emptyList').innerHTML = !shown.length
    ? `<p class="rounded-lg border border-emerald-300 bg-emerald-50 p-4 text-emerald-800 font-semibold">${all.length ? 'Nenhuma pendência neste segmento.' : 'Nenhuma pendência: todas as matérias dos relatórios salvos têm notas digitadas.'}</p>`
    : `<p class="text-slate-600">${shown.length} turma(s) com ${nMat} matéria(s) sem nenhuma nota digitada.</p>` + shown.map(({ e, seg, lines }) => `<div>
    <h3 class="font-semibold"><a href="#/r/${esc(e.id)}" data-pend-open class="text-indigo-700 hover:underline">${esc(e.name)}</a> <span class="font-normal text-slate-500">${seg ? '· ' + SEG_LABEL[seg] : ''}${e.bim ? ' · ' + bimLabel(e.bim) : ''}</span></h3>
    <ul class="mt-1 rounded-lg border border-amber-300 bg-amber-50 p-3 space-y-1">${lines.map(l => `<li><span class="font-semibold text-amber-900">${esc(l.mat)}</span><br><span class="text-amber-800">${l.profs.length ? 'Prof.: ' + l.profs.map(esc).join(', ') : '<i>professor não cadastrado para esta turma</i>'}</span></li>`).join('')}</ul></div>`).join('');
}
async function showEmptySubjectsModal(manual) {
  PEND.groups = await findPendencies();
  if (!manual && !PEND.groups.length) return;
  renderPendencies();
  Dlg.open($('#emptyModal'), { focus: '#emptyOk' });
}

/* ---------- modal de edição em bloco das listas ---------- */
// Botão "Restaurar do arquivo": relê os md e preenche os textareas (não grava até clicar em Salvar).
const E = { initial: {} };
const edTa = k => $('#ta-' + k);

function buildEditorCols() {
  $('#eCols').innerHTML = KINDS.map(k => `
    <div class="ed-col" data-ek="${k}">
      <label for="ta-${k}" class="block text-sm font-semibold mb-1">${KIND_LABEL[k]}</label>
      <div class="ed-box"><div class="ed-gut" aria-hidden="true"></div>
        <textarea id="ta-${k}" class="ed-ta" wrap="off" autocomplete="off" aria-describedby="info-${k}" placeholder="Uma linha = um item.&#10;Cole aqui um bloco do Word ou do Excel."></textarea></div>
      <div id="info-${k}" class="mt-1 text-xs" aria-live="polite"><p class="ed-count font-semibold text-slate-700"></p><ul class="ed-warn list-disc pl-4"></ul></div>
    </div>`).join('');
}

const ROW_MARK = { empty: ['·', 'Linha vazia (ignorada)'], dup: ['=', 'Duplicada (fundida com a anterior)'], over: ['!', 'Passa do máximo de ' + Core.MAX_ITEMS + ' itens (não será salva)'] };
function renderEditorCol(k) {
  const col = $(`.ed-col[data-ek="${k}"]`), ta = edTa(k);
  const { lines, rows, stats } = Core.parseItemLines(ta.value);
  col.querySelector('.ed-gut').replaceChildren(...rows.map(r => {
    const d = document.createElement('div');
    if (r.st === 'ok') { d.textContent = r.n + (r.cut ? '✂' : ''); if (r.cut) { d.className = 'bad'; d.title = 'Acima de ' + Core.MAX_ITEM_LEN + ' caracteres: será cortada'; } }
    else { d.textContent = ROW_MARK[r.st][0]; d.title = ROW_MARK[r.st][1]; d.className = 'bad'; }
    return d;
  }));
  col.querySelector('.ed-count').textContent = lines.length + (lines.length === 1 ? ' item' : ' itens') + ' (máximo ' + Core.MAX_ITEMS + ')';
  const w = [];
  if (stats.empty) w.push([stats.empty + ' linha(s) vazia(s) serão ignoradas', 'text-amber-800']);
  if (stats.dup) w.push([stats.dup + ' linha(s) duplicada(s) serão fundidas', 'text-amber-800']);
  if (stats.long) w.push([stats.long + ' linha(s) acima de ' + Core.MAX_ITEM_LEN + ' caracteres serão cortadas', 'text-amber-800']);
  if (stats.over) w.push([stats.over + ' linha(s) além do máximo de ' + Core.MAX_ITEMS + ' itens: remova para poder salvar', 'text-red-700 font-semibold']);
  col.querySelector('.ed-warn').replaceChildren(...w.map(([t, c]) => { const li = document.createElement('li'); li.textContent = t; li.className = c; return li; }));
  return stats.over;
}
function renderEditor() {
  const over = KINDS.map(renderEditorCol).reduce((a, b) => a + b, 0);
  $('#eOk').disabled = over > 0;
  $('#eErr').textContent = over > 0 ? 'Há itens acima do limite de ' + Core.MAX_ITEMS + ' em uma das listas.' : '';
}
const edDirty = () => KINDS.some(k => edTa(k).value !== E.initial[k]);

function openEditor(focusKind) {
  KINDS.forEach(k => { edTa(k).value = E.initial[k] = S.db[k].map(it => it.text).join('\n'); });
  renderEditor();
  Dlg.open($('#editor'), { onOk: saveEditor, sticky: true, focus: '#ta-' + (focusKind || 'causas'),
    canClose: () => !edDirty() || confirm('Descartar as alterações feitas nas listas?') });
}

function saveEditor() {
  if (!Dlg.top() || Dlg.top().el.id !== 'editor' || $('#eOk').disabled) return;
  let nextId = S.db.nextId; const res = {};
  KINDS.forEach(k => { res[k] = Core.reconcileItems(S.db[k], edTa(k).value, nextId); nextId = res[k].nextId; });
  // itens removidos que estão marcados em alunos desta planilha (só contagens, nunca nomes)
  const gone = {}; let goneMarked = 0; const hit = new Set();
  KINDS.forEach(k => {
    gone[k] = new Set(res[k].removedIds);
    const seenIds = new Set();
    S.students.forEach((st, i) => st[k].forEach(id => { if (gone[k].has(id)) { hit.add(i); seenIds.add(id); } }));
    goneMarked += seenIds.size;
  });
  if (hit.size && !confirm('Você removeu ' + goneMarked + ' item(ns) que estão marcados em ' + hit.size + ' aluno(s) desta planilha. Essas marcações serão apagadas. Continuar?')) return;
  S.db = { causas: res.causas.items, provs: res.provs.items, nextId };
  Repo.saveDB(S.db);
  if (hit.size || S.students.some(st => KINDS.some(k => Core.keepKnown(st[k], S.db[k]).length !== st[k].length))) {
    S.students.forEach(st => KINDS.forEach(k => { st[k] = Core.keepKnown(st[k], S.db[k]); }));
    saveMarks();
  }
  if (M.i >= 0) { KINDS.forEach(k => { M.sel[k] = new Set(Core.keepKnown([...M.sel[k]], S.db[k])); }); renderModal(); }   // modal por aluno aberto por baixo
  Dlg.close($('#editor')); refresh(); toast('Listas salvas');
}

function updateInactCount() {
  const n = S.students.filter(st => st.status).length;
  $('#inactCount').textContent = n ? ' (' + n + ')' : '';
}
function updateDbCount() { $('#dbCount').textContent = S.db.causas.length + ' causa(s) · ' + S.db.provs.length + ' providência(s)'; }

/* ---------- edição inline: notas e campos do cabeçalho ---------- */
let editing = null, pending = false, ptrDown = false;
const gradeCell = (i, s) => $(`#sheet td.grade[data-i="${i}"][data-s="${s}"]`);
// vizinho navegável (linhas inativas não têm td.grade, então são puladas)
function neighbor(td, dr, dc) {
  if (dc) { let c = dc > 0 ? td.nextElementSibling : td.previousElementSibling; while (c && !c.classList.contains('grade')) c = dc > 0 ? c.nextElementSibling : c.previousElementSibling; return c; }
  let r = dr > 0 ? td.parentElement.nextElementSibling : td.parentElement.previousElementSibling;
  while (r) { const c = r.querySelector(`td.grade[data-s="${td.dataset.s}"]`); if (c) return c; r = dr > 0 ? r.nextElementSibling : r.previousElementSibling; }
  return null;
}
const MOVES = { down: [1, 0], up: [-1, 0], right: [0, 1], left: [0, -1] };

function setGrade(i, s, v) {
  const st = S.students[i], k = gk(S.subjects[s]);
  if (v === '' || v === st.orig[s]) { st.grades[s] = st.orig[s]; delete st.edits[k]; }   // vazio/igual ao original: volta ao valor da planilha
  else { st.grades[s] = v; st.edits[k] = v; }
  saveMarks();   // autosave
}
function paintCell(td, i, s) {
  const st = S.students[i], raw = st.grades[s], n = Core.toNum(raw);
  td.className = 'grade' + (n !== null && n < (+S.opts.media || 0) ? ' low' : '') + (st.edits[gk(S.subjects[s])] ? ' ed' : '');
  td.textContent = Core.fmtGrade(raw);
}

function startEdit(td, first) {
  if (editing) return;
  const i = +td.dataset.i, s = +td.dataset.s;
  const inp = document.createElement('input');
  inp.className = 'cell-in'; inp.type = 'text'; inp.inputMode = 'numeric'; inp.maxLength = 3; inp.autocomplete = 'off'; inp.setAttribute('aria-label', 'Nota');
  inp.value = first !== undefined ? first : S.students[i].grades[s];
  td.textContent = ''; td.appendChild(inp);
  editing = { inp, i, s };
  inp.focus();
  if (first === undefined) inp.select(); else inp.setSelectionRange(inp.value.length, inp.value.length);
  inp.addEventListener('blur', () => finishEdit(true, null, true));
}

// deferred = saiu por clique/blur: atualiza só a célula e adia o redesenho para depois do clique (senão o alvo do clique se perde)
function finishEdit(save, move, deferred) {
  if (!editing) return;
  const { inp, i, s } = editing; editing = null;
  const td = gradeCell(i, s);
  if (save) {
    const v = Core.parseIntGrade(inp.value);
    if (v === null) toast('Digite um número inteiro (até 3 dígitos) ou - (sem nota).'); else setGrade(i, s, v);
  }
  if (deferred) { if (td) paintCell(td, i, s); queueFlush(); return; }
  const t = move && td && neighbor(td, ...MOVES[move]);
  const ni = t ? +t.dataset.i : i, ns = t ? +t.dataset.s : s;
  refresh(); const f = gradeCell(ni, ns); if (f) f.focus();
}
function queueFlush() { pending = true; if (!ptrDown) setTimeout(flush, 0); }
function flush() {
  if (!pending || editing) return; pending = false;
  const a = document.activeElement, hk = a && a.dataset && a.dataset.hmeta;   // campo do cabeçalho em edição: devolve o foco após o redesenho
  refresh();
  if (hk) { const el = $(`#sheet [data-hmeta="${hk}"]`); if (el) { el.focus(); const r = document.createRange(); r.selectNodeContents(el); r.collapse(false); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r); } }
}

function bindInline() {
  const sh = $('#sheet');
  window.addEventListener('pointerdown', () => { ptrDown = true; }, true);
  ['pointerup', 'pointercancel'].forEach(ev => window.addEventListener(ev, () => { ptrDown = false; setTimeout(flush, 0); }, true));
  sh.addEventListener('click', e => {   // um clique já seleciona e abre a edição
    const td = e.target.closest('td.grade'); if (!td || e.target.closest('input.cell-in')) return;
    const i = td.dataset.i, s = td.dataset.s; flush();
    const t = gradeCell(i, s); if (t) startEdit(t);
  });
  sh.addEventListener('keydown', e => {
    if (e.target.closest('input.cell-in')) {
      if (e.key === 'Enter') { e.preventDefault(); finishEdit(true, e.shiftKey ? 'up' : 'down'); }
      else if (e.key === 'Escape') { e.preventDefault(); finishEdit(false); }
      else if (e.key === 'Tab') { e.preventDefault(); finishEdit(true, e.shiftKey ? 'left' : 'right'); }
      return;
    }
    const td = e.target.closest('td.grade');
    if (td) {
      const mv = { ArrowDown: 'down', ArrowUp: 'up', ArrowRight: 'right', ArrowLeft: 'left' }[e.key];
      if (mv) { e.preventDefault(); const t = neighbor(td, ...MOVES[mv]); if (t) t.focus(); }
      else if (e.key === 'Enter' || e.key === 'F2') { e.preventDefault(); startEdit(td); }
      else if (/^[\d-]$/.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); startEdit(td, e.key); }
      else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); setGrade(+td.dataset.i, +td.dataset.s, ''); const i = td.dataset.i, s = td.dataset.s; refresh(); const f = gradeCell(i, s); if (f) f.focus(); }
      return;
    }
    if (e.target.dataset && e.target.dataset.hmeta && e.key === 'Enter') { e.preventDefault(); e.target.blur(); }
  });
  // cabeçalho: texto puro, grava a cada tecla (sem redesenhar); o A4 é refeito ao sair do campo
  sh.addEventListener('input', e => {
    const frame = e.target.closest && e.target.closest('.ata-frame');
    if (frame) { S.ata = frame.innerHTML; ataScheduleSave(); return; }   // ata: guarda o conteúdo e agenda o autosave, sem redesenhar
    const k = e.target.dataset && e.target.dataset.hmeta; if (!k) return;
    S.meta[k] = e.target.textContent.replace(/[\s\u00a0]+/g, ' ').trim();
    const side = $(`input[data-meta="${k}"]`); if (side) side.value = S.meta[k];
    persistPrefs(); persistReportSoon();
  });
  sh.addEventListener('paste', e => {
    const frame = e.target.closest && e.target.closest('.ata-frame');
    if (frame) { e.preventDefault(); document.execCommand('insertText', false, e.clipboardData.getData('text') || ''); return; }   // ata: cola como texto puro
    if (!(e.target.dataset && e.target.dataset.hmeta)) return;
    e.preventDefault(); document.execCommand('insertText', false, (e.clipboardData.getData('text') || '').replace(/\s+/g, ' '));
  });
  sh.addEventListener('focusout', e => {
    if (e.target.dataset && e.target.dataset.hmeta) { queueFlush(); return; }
    const frame = e.target.closest && e.target.closest('.ata-frame');
    if (frame) { S.ata = sanitizeAta(frame.innerHTML); ataFlushSave(); queueFlush(); }   // ao sair da ata: sanitiza, salva e remede o A4
  });
}

/* ---------- barra lateral: sanfona ---------- */
function applySidebar() {
  const open = S.opts.sidebar !== false;
  $('#sidebar').classList.toggle('sb-collapsed', !open);
  $('#sbClose').classList.toggle('hidden', !open);
  $('#sbOpen').classList.toggle('hidden', open);
  $('#sbClose').setAttribute('aria-expanded', String(open)); $('#sbOpen').setAttribute('aria-expanded', String(open));
}
function bindSidebar() {
  const toggle = () => { S.opts.sidebar = S.opts.sidebar === false; applySidebar(); persistPrefs(); $(S.opts.sidebar ? '#sbClose' : '#sbOpen').focus(); };
  $('#sbClose').addEventListener('click', toggle); $('#sbOpen').addEventListener('click', toggle);
  $$('details[data-sec]').forEach(d => {
    d.open = !(S.opts.sec && S.opts.sec[d.dataset.sec] === false);
    d.addEventListener('toggle', () => { S.opts.sec = { ...S.opts.sec, [d.dataset.sec]: d.open }; persistPrefs(); });
  });
}

/* ---------- eventos ---------- */
function bind() {
  $('#fileInput').addEventListener('change', e => { const fs = Array.from(e.target.files); e.target.value = ''; if (fs.length) handleFiles(fs); });
  ['dragover', 'drop'].forEach(ev => window.addEventListener(ev, e => e.preventDefault()));
  window.addEventListener('drop', e => { const fs = e.dataTransfer ? Array.from(e.dataTransfer.files) : []; if (fs.length) handleFiles(fs); });
  $('#sheetSelect').addEventListener('change', e => { if (S.wb) startUpload(sheetRows(e.target.value), e.target.value, true).catch(err => { msg(err.message, 'error'); $('#sheetSelect').value = S.sheet; }); });
  $('#btnDemo').addEventListener('click', () => { S.wb = null; S.fileName = 'exemplo.xlsx'; $('#sheetBox').classList.add('hidden'); msg(''); ingest(demoRows(), 'exemplo.xlsx|demo').catch(err => msg(err.message, 'error')); });

  $$('[data-meta]').forEach(i => i.addEventListener('input', () => { S.meta[i.dataset.meta] = i.value; persistPrefs(); persistReportSoon(); scheduleRefresh(); }));
  $$('[data-opt]').forEach(i => i.addEventListener('input', () => {
    const k = optKey(i.dataset.opt);   // no quinto conceito, MÉDIA/M<x gravam na opção própria dele
    S.opts[k] = i.type === 'checkbox' ? i.checked : i.type === 'number' ? (parseFloat(i.value) || 0) : i.value;
    persistPrefs(); scheduleRefresh();
  }));
  $$('[data-view]').forEach(b => b.addEventListener('click', () => { S.opts.view = b.dataset.view; syncOptInputs(); persistPrefs(); refresh(); }));

  $('#subjList').addEventListener('input', e => {
    const t = e.target;
    if (t.dataset.sg !== undefined) { const s = S.subjects[+t.dataset.sg]; const v = t.value.toUpperCase().slice(0, 8); t.value = v; s.sigla = v || '?'; scheduleRefresh(); persistReportSoon(); }
  });
  $('#subjList').addEventListener('change', e => {
    const t = e.target;
    if (t.dataset.sc !== undefined) { S.subjects[+t.dataset.sc].include = t.checked; scheduleRefresh(); persistReportSoon(); }
  });
  $('#subjAll').addEventListener('click', () => { S.subjects.forEach(s => s.include = true); renderSubjList(); refresh(); persistReportSoon(); });
  $('#subjNone').addEventListener('click', () => { S.subjects.forEach(s => s.include = false); renderSubjList(); refresh(); persistReportSoon(); });

  $('#btnPrint').addEventListener('click', () => {   // fora da tela do relatório (histórico/início), volta a ele antes de imprimir
    if (document.body.dataset.view === 'app') { window.print(); return; }
    location.hash = S.reportId ? '#/r/' + S.reportId : '#/';
    setTimeout(() => window.print(), 400);
  });
  let oldTitle = document.title;
  window.addEventListener('beforeprint', () => { cancelAnimationFrame(rafId); refresh(); ataFlushSave(); oldTitle = document.title; document.title = 'Rendimento ' + (S.meta.turma || '') + ' ' + (S.meta.periodo || ''); });
  window.addEventListener('afterprint', () => { document.title = oldTitle; });
  window.addEventListener('beforeunload', () => { ataFlushSave(); });

  // ---------- ata: barra de formatação ----------
  const ataFrame = ataFrameEl;
  $$('#ataBar [data-ata-cmd]').forEach(b => {
    b.addEventListener('mousedown', e => e.preventDefault());   // não rouba o foco/seleção da ata
    b.addEventListener('click', () => { const f = ataFrame(); if (!f) return; f.focus(); document.execCommand(b.dataset.ataCmd); S.ata = f.innerHTML; ataScheduleSave(); ataSyncButtons(); });
  });
  $$('#ataBar [data-ata-align]').forEach(b => {
    b.addEventListener('mousedown', e => e.preventDefault());
    b.addEventListener('click', () => ataAlign(b.dataset.ataAlign));
  });
  $('#ataImg').addEventListener('mousedown', e => e.preventDefault());
  $('#ataImg').addEventListener('click', () => pickLogo('selo'));   // imagem da ata: global, vale para todos os relatórios
  document.addEventListener('selectionchange', () => { const a = document.activeElement; if (a && a.classList && a.classList.contains('ata-frame')) ataSyncButtons(); });

  // ---------- logos: envio e remoção ----------
  const pickLogo = side => { ataPendingLogo = side; $('#logoFile').click(); };
  const rmLogo = side => { if (S.logos[side] && confirm(side === 'selo' ? 'Remover a imagem da ata de todos os relatórios?' : 'Remover esta logo?')) { S.logos[side] = null; Repo.saveLogos(S.logos); refresh(); } };
  $('#logoFile').addEventListener('change', async e => {
    const f = e.target.files[0]; e.target.value = ''; const side = ataPendingLogo; ataPendingLogo = null;
    if (!f || !side) return;
    try { const url = side === 'selo' ? await fileToDataUrl(f, 160, 120 * 1024) : await fileToDataUrl(f, 400, 400 * 1024); S.logos[side] = url; Repo.saveLogos(S.logos); refresh(); }
    catch (err) { toast(err.message); }
  });
  $$('[data-logo-pick]').forEach(b => b.addEventListener('click', () => pickLogo(b.dataset.logoPick)));
  $$('[data-logo-rm]').forEach(b => b.addEventListener('click', () => rmLogo(b.dataset.logoRm)));
  $('#sheet').addEventListener('click', e => {   // placeholders e botão × dentro do cabeçalho da folha
    const add = e.target.closest('[data-logo-add]'); if (add) { pickLogo(add.dataset.logoAdd); return; }
    const del = e.target.closest('[data-logo-del]'); if (del) rmLogo(del.dataset.logoDel);
  });

  $('#btnClear').addEventListener('click', () => {
    if (!S.students.length || !confirm('Apagar todas as causas e providências marcadas nesta planilha?')) return;
    S.students.forEach(st => { st.causas = []; st.provs = []; }); saveMarks(); refresh();
  });
  $('#btnResetDB').addEventListener('click', () => {
    const n = S.students.filter(st => st.causas.length || st.provs.length).length;
    if (!confirm('Apagar todas as causas e providências cadastradas? ' + n + ' aluno(s) desta planilha terão as marcações apagadas. Marcações de outras planilhas também deixam de valer.')) return;
    S.db = { causas: [], provs: [], nextId: S.db.nextId };   // nextId é mantido: ids nunca são reutilizados
    Repo.saveDB(S.db);
    S.students.forEach(st => { st.causas = []; st.provs = []; }); saveMarks();
    if (M.i >= 0) closeModal();
    refresh(); toast('Causas e providências apagadas');
  });

  // célula clicável (delegação)
  $('#sheet').addEventListener('click', e => {
    const td = e.target.closest('td.sel'); if (td) { openModal(td.dataset.kind, +td.dataset.i); return; }
    const r = e.target.closest('td.res'); if (r) openResModal(+r.dataset.res);
  });
  $('#sheet').addEventListener('keydown', e => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const td = e.target.closest('td.sel'); if (td) { e.preventDefault(); openModal(td.dataset.kind, +td.dataset.i); return; }
    const r = e.target.closest('td.res'); if (r) { e.preventDefault(); openResModal(+r.dataset.res); }
  });
  // situação final (quinto conceito): um clique, Enter/Espaço ou as teclas 1 a 5 escolhem e fecham
  $('#resPills').addEventListener('click', e => { const p = e.target.closest('[data-fin]'); if (p) setFinal(p.dataset.fin); });
  $('#resModal').addEventListener('keydown', e => {
    const p = e.target.closest('[data-fin]');
    if (p && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); setFinal(p.dataset.fin); }
    else if (/^[1-5]$/.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); setFinal(FINAL[+e.key - 1][0]); }
    else if (['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp'].includes(e.key) && p) {
      e.preventDefault(); const all = $$('#resPills [data-fin]'), d = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1;
      all[(all.indexOf(p) + d + all.length) % all.length].focus();
    }
  });
  $('#resCancel').addEventListener('click', () => Dlg.close($('#resModal')));

  // modal por aluno (causas + providências no mesmo modal)
  $('#modal').addEventListener('click', e => {
    if (e.target.closest('#mSugBtn')) { suggestedProvs().forEach(id => M.sel.provs.add(id)); renderModal(); return; }
    const p = e.target.closest('.pill[data-kind]'); if (p) { toggleSel(p.dataset.kind, +p.dataset.id); return; }
    const c = e.target.closest('[data-mclear]'); if (c) { M.sel[c.dataset.mclear].clear(); renderModal(); }
  });
  $('#modal').addEventListener('keydown', e => {
    const p = e.target.closest('.pill[data-kind]');
    if (p && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault(); const k = p.dataset.kind, id = +p.dataset.id; toggleSel(k, id);
      const again = $(`#mPills-${k} [data-id="${id}"]`); if (again) again.focus();
    }
  });
  $('#mCancel').addEventListener('click', closeModal);
  $('#mOk').addEventListener('click', confirmModal);
  $('#warnOk').addEventListener('click', () => Dlg.close($('#warnModal')));

  // editor de listas (pontos de entrada: barra lateral e modal por aluno)
  buildEditorCols();
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-open-editor]'); if (!b) return;
    openEditor(b.dataset.openEditor === 'current' ? M.focus : null);
  });
  KINDS.forEach(k => {
    const ta = edTa(k), gut = $(`.ed-col[data-ek="${k}"] .ed-gut`);
    ta.addEventListener('input', renderEditor);
    ta.addEventListener('scroll', () => { gut.scrollTop = ta.scrollTop; });
  });
  $('#eOk').addEventListener('click', saveEditor);
  $('#eCancel').addEventListener('click', () => Dlg.tryClose($('#editor')));
  $('#eExample').addEventListener('click', async () => {
    if (KINDS.some(k => edTa(k).value.trim()) && !confirm('Substituir o texto atual dos dois campos pelo conteúdo dos arquivos? (Nada é salvo até clicar em Salvar.)')) return;
    if (!await loadDefaultLists()) { toast('Não foi possível ler os arquivos de causas e providências.'); return; }
    KINDS.forEach(k => { edTa(k).value = DEFAULT_LISTS[k].join('\n'); }); renderEditor(); edTa('causas').focus();
  });

  // diálogos: Esc, Ctrl+Enter, fundo e Tab preso dentro do diálogo do topo
  document.addEventListener('mousedown', e => { const d = Dlg.top(); if (d && !d.sticky && e.target === d.el) Dlg.tryClose(d.el); });
  document.addEventListener('keydown', e => {
    const d = Dlg.top(); if (!d) return;
    if (e.key === 'Escape') { e.preventDefault(); Dlg.tryClose(d.el); }
    else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); if (d.onOk) d.onOk(); }
    else if (e.key === 'Tab') {
      const f = [...d.el.querySelectorAll(FOCUSABLE)].filter(x => x.offsetParent !== null); if (!f.length) return;
      const first = f[0], last = f[f.length - 1];
      if (e.shiftKey && (document.activeElement === first || !d.el.contains(document.activeElement))) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && (document.activeElement === last || !d.el.contains(document.activeElement))) { e.preventDefault(); first.focus(); }
    }
  });
}

const BACKUP_MAX_DAYS = 30, BACKUP_SNOOZE_DAYS = 7, DAY_MS = 86400000;
async function backupReminder() {
  const [n, info] = [(await Repo.listReports()).length, await Repo.getBackupInfo()], now = Date.now();
  if (!n || now < info.snooze || (info.last && now - info.last < BACKUP_MAX_DAYS * DAY_MS)) return;
  $('#backupNagText').textContent = info.last
    ? 'Último backup há ' + Math.floor((now - info.last) / DAY_MS) + ' dias. Seus dados ficam só neste navegador.'
    : 'Você ainda não fez backup. Seus dados ficam só neste navegador e somem se os dados do site forem limpos.';
  $('#backupNag').classList.remove('hidden');
}

async function init() {
  await Promise.all([loadDefaultLists(), seedTeachersLater()]);
  const p = await Repo.getPrefs();
  if (p) { Object.assign(S.meta, p.meta || {}); Object.assign(S.opts, p.opts || {}); }
  S.db = await Repo.getDB();
  S.logos = await Repo.getLogos();
  S.meta.data = new Date().toLocaleDateString('pt-BR');
  try { document.execCommand('styleWithCSS', false, false); } catch {}   // prefere <b>/<i>/<u> a style inline na ata
  bind(); bindInline(); bindSidebar(); applySidebar(); requestAnimationFrame(() => requestAnimationFrame(() => $('#sbWrap').classList.add('sb-anim'))); S.opts.view = 'a4';   // todo carregamento inicial começa na visualização Folha A4 (a escolha vale só durante a sessão)
  bindHist(); bindTeachers(); bindZoom(); syncMetaInputs(); syncOptInputs(); refresh();
  updateHistCount();
  await route();
  $('#emptyOk').addEventListener('click', () => Dlg.close($('#emptyModal')));
  $('#emptyList').addEventListener('click', e => { if (e.target.closest('[data-pend-open]')) Dlg.close($('#emptyModal')); });
  $('#btnPend').addEventListener('click', () => showEmptySubjectsModal(true));
  // views por segmento (Histórico e modal de pendências compartilham a escolha)
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-seg-group] [data-seg]'); if (!b) return;
    S.opts.seg = b.dataset.seg; persistPrefs(); renderSegGroups();
    if (document.body.dataset.view === 'hist') histRender();
    if (!$('#emptyModal').classList.contains('hidden')) renderPendencies();
  });
  await showEmptySubjectsModal(false);
  $('#backupNagNow').addEventListener('click', () => exportReports(0, true));
  $('#backupNagLater').addEventListener('click', async () => { $('#backupNag').classList.add('hidden'); const i = await Repo.getBackupInfo(); i.snooze = Date.now() + BACKUP_SNOOZE_DAYS * DAY_MS; await Repo.saveBackupInfo(i); });
  backupReminder();
}

let deferredInstall = null;
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferredInstall = e; $('#btnInstall').classList.remove('hidden'); });
window.addEventListener('appinstalled', () => { deferredInstall = null; $('#btnInstall').classList.add('hidden'); toast('App instalado'); });
$('#btnInstall').addEventListener('click', async () => {
  if (!deferredInstall) return;
  deferredInstall.prompt(); await deferredInstall.userChoice.catch(() => {});
  deferredInstall = null; $('#btnInstall').classList.add('hidden');
});
if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
init();
})();
