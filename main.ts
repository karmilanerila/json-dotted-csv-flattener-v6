// Fastest nested JSON flattener to dotted CSV.
// Reads the one /input/<id>.in file, writes /output/<id>.out (the local
// grade driver hands those directories over as MAKEFUN_INPUT_DIR /
// MAKEFUN_OUTPUT_DIR instead).
//
// Architecture (single pass over the input text, no JSON.parse of the whole
// document):
//   * IndexOf-based scanner: string tokens are skipped with native search,
//     leaf values are sliced out of the input text. Numbers keep their input
//     text (the rules guarantee it is already the JSON.stringify form),
//     arrays keep their token text minus inter-token whitespace (likewise
//     guaranteed to be the JSON.stringify form), and only strings that
//     contain backslash escapes are decoded, via JSON.parse on that one
//     token. A raw (escape-free) string can only need CSV quoting for a
//     comma, because a quote, LF or CR cannot appear raw inside a JSON
//     string.
//   * Trie-interned columns: each distinct key path is a node; a column name
//     string is built once per column, never per row. A registry keyed by
//     full dotted name merges a dotted key ("a.b") with the nested path
//     a -> b into one shared node, so both spellings fill the same column
//     and share children.
//   * Sparse rows: cells are stored as parallel id/value arrays. Emit sorts
//     each sparse row's cells by column position (insertion sort, rows are
//     short) and writes comma runs with Buffer.fill; dense rows use a
//     reused row array and one join. Output is written straight into a
//     preallocated Buffer, avoiding a giant rope flatten + re-encode.

const fs = process.getBuiltinModule('node:fs');
const NEED = /[,"\n\r]/;

const inDir = process.env.MAKEFUN_INPUT_DIR || '/input';
const outDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';
let inName = '';
for (const name of fs.readdirSync(inDir)) {
  if (name.endsWith('.in')) { inName = name; break; }
}
const text = fs.readFileSync(inDir + '/' + inName, 'utf8');
const len = text.length;
let i = 0;

const nameMap = new Map();
const colNames = [];
const root = { id: -1, name: '', kids: Object.create(null) };
const ids = [];
const vals = [];
const rowStart = [0];
let rows = 0;
let valsLen = 0;
let rawNoEscape = false;

function skipWs() {
  while (i < len) {
    const c = text.charCodeAt(i);
    if (c === 32 || c === 10 || c === 13 || c === 9) i++;
    else return;
  }
}

// text[i] is the opening quote. Returns the decoded string and advances i
// past the closing quote. Sets rawNoEscape when the token had no escapes.
function readString() {
  const start = i;
  let j = text.indexOf('"', i + 1);
  const raw = text.slice(start + 1, j);
  if (raw.indexOf('\\') < 0) {
    i = j + 1;
    rawNoEscape = true;
    return raw;
  }
  for (;;) {
    let bs = 0;
    let k = j - 1;
    while (k > start && text.charCodeAt(k) === 92) { bs++; k--; }
    if ((bs & 1) === 0) break;
    j = text.indexOf('"', j + 1);
  }
  i = j + 1;
  rawNoEscape = false;
  return JSON.parse(text.slice(start, j + 1));
}

// text[i] is '['. Returns the CSV cell for the array: its compact JSON text,
// quoted (with inner quotes doubled) when it holds a quote or a comma.
function readArray() {
  let out = '';
  let depth = 0;
  for (;;) {
    skipWs();
    const c = text[i];
    if (c === '"') {
      const start = i;
      let j = text.indexOf('"', i + 1);
      if (text.slice(i + 1, j).indexOf('\\') >= 0) {
        for (;;) {
          let bs = 0;
          let k = j - 1;
          while (k > start && text.charCodeAt(k) === 92) { bs++; k--; }
          if ((bs & 1) === 0) break;
          j = text.indexOf('"', j + 1);
        }
      }
      out += text.slice(start, j + 1);
      i = j + 1;
    } else if (c === '[' || c === '{') {
      depth++; out += c; i++;
    } else if (c === ']' || c === '}') {
      depth--; out += c; i++;
      if (depth === 0) break;
    } else if (c === ',' || c === ':') {
      out += c; i++;
    } else {
      let j = i + 1;
      while (j < len) {
        const cc = text.charCodeAt(j);
        if (cc === 44 || cc === 93 || cc === 125 || cc === 32 || cc === 10 || cc === 13 || cc === 9) break;
        j++;
      }
      out += text.slice(i, j);
      i = j;
    }
  }
  if (out.indexOf('"') >= 0) return '"' + out.replaceAll('"', '""') + '"';
  if (out.indexOf(',') >= 0) return '"' + out + '"';
  return out;
}

// text[i] is '{'. Walks one object, appending leaf cells for its fields.
function readObject(node) {
  i++; // {
  skipWs();
  if (text[i] === '}') { i++; return; }
  for (;;) {
    skipWs();
    const k = readString();
    let child = node.kids[k];
    if (child === undefined) {
      const name = node === root ? k : node.name + '.' + k;
      child = nameMap.get(name);
      if (child === undefined) {
        child = { id: -1, name, kids: Object.create(null) };
        nameMap.set(name, child);
      }
      node.kids[k] = child;
    }
    skipWs();
    i++; // :
    skipWs();
    const c = text[i];
    if (c === '{') {
      readObject(child);
    } else {
      if (child.id < 0) { child.id = colNames.length; colNames.push(child.name); }
      ids.push(child.id);
      let cell;
      if (c === '"') {
        const s = readString();
        if (rawNoEscape) cell = s.indexOf(',') < 0 ? s : '"' + s + '"';
        else cell = NEED.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s;
      } else if (c === '[') {
        cell = readArray();
      } else if (c === 'n') {
        i += 4; cell = '';
      } else if (c === 't') {
        i += 4; cell = 'true';
      } else if (c === 'f') {
        i += 5; cell = 'false';
      } else {
        let j = i + 1;
        while (j < len) {
          const cc = text.charCodeAt(j);
          if (cc === 44 || cc === 125 || cc === 32 || cc === 10 || cc === 13 || cc === 9) break;
          j++;
        }
        cell = text.slice(i, j);
        i = j;
      }
      vals.push(cell);
      valsLen += cell.length;
    }
    skipWs();
    if (text[i] === ',') { i++; continue; }
    i++; // }
    return;
  }
}

skipWs();
i++; // [
skipWs();
if (text[i] !== ']') {
  for (;;) {
    skipWs();
    readObject(root);
    rows++;
    rowStart.push(ids.length);
    skipWs();
    if (text[i] === ',') { i++; continue; }
    break;
  }
}

// Column order: JavaScript's default string sort (UTF-16 code units).
const ncols = colNames.length;
const sorted = colNames.slice().sort();
const pos = new Int32Array(ncols);
let headerLen = 0;
const headerNames = new Array(ncols);
for (let x = 0; x < ncols; x++) {
  const name = sorted[x];
  pos[nameMap.get(name).id] = x;
  const h = NEED.test(name) ? '"' + name.replaceAll('"', '""') + '"' : name;
  headerNames[x] = h;
  headerLen += h.length + 1;
}

// Capacity: every output char is either a header char, a comma/LF (at most
// ncols + 1 per row) or a cell char; UTF-8 needs at most 3 bytes per char.
const buf = Buffer.allocUnsafe((headerLen + rows * (ncols + 1) + valsLen + 16) * 3);
let off = buf.write(headerNames.join(','), 0, 'utf8');
buf[off++] = 10;

const denseRow = new Array(ncols);
for (let r = 0; r < rows; r++) {
  const s = rowStart[r];
  const e = rowStart[r + 1];
  if (ncols > 0 && (e - s) * 2 >= ncols) {
    denseRow.fill('');
    for (let x = s; x < e; x++) denseRow[pos[ids[x]]] = vals[x];
    off += buf.write(denseRow.join(','), off, 'utf8');
    buf[off++] = 10;
    continue;
  }
  for (let x = s + 1; x < e; x++) {
    const id = ids[x];
    const val = vals[x];
    const p = pos[id];
    let j = x - 1;
    while (j >= s && pos[ids[j]] > p) {
      ids[j + 1] = ids[j];
      vals[j + 1] = vals[j];
      j--;
    }
    ids[j + 1] = id;
    vals[j + 1] = val;
  }
  let prev = -1;
  for (let x = s; x < e; x++) {
    const p = pos[ids[x]];
    const commas = prev < 0 ? p : p - prev;
    if (commas) { buf.fill(44, off, off + commas); off += commas; }
    off += buf.write(vals[x], off, 'utf8');
    prev = p;
  }
  const tail = e > s ? ncols - 1 - prev : (ncols > 0 ? ncols - 1 : 0);
  if (tail) { buf.fill(44, off, off + tail); off += tail; }
  buf[off++] = 10;
}

fs.writeFileSync(outDir + '/' + inName.slice(0, -3) + '.out', buf.subarray(0, off));
