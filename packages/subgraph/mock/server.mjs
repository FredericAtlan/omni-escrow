#!/usr/bin/env node
// Simulated GraphQL endpoint of the subgraph (simulation mode, no network, no dependency).
// - Schema: ../schema.graphql (single source, shared with the real subgraph).
// - Data: mock/fixtures/local-sim.json replayed by mock/store.mjs (LOCAL_SIM scenario of the local simulation).
// - Language: subset of The Graph queries: escrow(id),
//   escrows(first, skip, orderBy, orderDirection, where: { id, status, status_not, status_in, dao, beneficiary, signer, releasePath }),
//   sub-selections of entity fields (deadlineExtensions, callbackSkips) and __type(name) introspection.
// - Responses in The Graph format: { data } or { errors: [{ message }] }.
// Usage: node packages/subgraph/mock/server.mjs  (port: SUBGRAPH_MOCK_PORT, 8000 by default; listens on 127.0.0.1)
import { createServer } from 'node:http';
import { readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildStore } from './store.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const SCHEMA_PATH = join(HERE, '..', 'schema.graphql');
export const FIXTURE_PATH = join(HERE, 'fixtures', 'local-sim.json');
export const HOST = '127.0.0.1';
export const DEFAULT_PORT = 8000;
const MAX_BODY = 1024 * 1024;

// ---------------------------------------------------------------- schema

/** Parses the enums and types of a schema.graphql (an SDL subset sufficient for the subgraph). */
export function parseSchema(text) {
  const clean = text
    .replace(/"""[\s\S]*?"""/g, '')
    .replace(/"(?:[^"\\\n]|\\.)*"/g, '')
    .replace(/#[^\n]*/g, '');
  const enums = new Map();
  const types = new Map();
  const blockRe = /\b(enum|type)\s+([A-Za-z_][A-Za-z0-9_]*)[^{]*\{([^}]*)\}/g;
  let m;
  while ((m = blockRe.exec(clean)) !== null) {
    const [, kind, name, body] = m;
    if (kind === 'enum') {
      enums.set(name, body.split(/\s+/).filter(Boolean));
    } else {
      const fields = new Map();
      const fieldRe = /([A-Za-z_][A-Za-z0-9_]*)\s*:\s*(\[?)\s*([A-Za-z_][A-Za-z0-9_]*)\s*(!?)\s*(\]?)\s*(!?)/g;
      let f;
      while ((f = fieldRe.exec(body)) !== null) {
        const list = f[2] === '[';
        fields.set(f[1], { type: f[3], list, nonNull: list ? f[6] === '!' : f[4] === '!' });
      }
      types.set(name, fields);
    }
  }
  return { enums, types };
}

let cachedSchema = null;
export function loadSchema() {
  if (!cachedSchema) cachedSchema = parseSchema(readFileSync(SCHEMA_PATH, 'utf8'));
  return cachedSchema;
}

let cachedStore = null;
/** Full fixture: { events, fallbackDelay, … }. */
export function loadFixture(path = FIXTURE_PATH) {
  const fx = JSON.parse(readFileSync(path, 'utf8'));
  if (!fx || !Array.isArray(fx.events)) throw new Error(`${path}: events field missing`);
  return fx;
}
export function loadFixtureEvents(path = FIXTURE_PATH) {
  return loadFixture(path).events;
}
export function defaultStore() {
  if (!cachedStore) {
    const fx = loadFixture();
    cachedStore = buildStore(fx.events, { fallbackDelay: fx.fallbackDelay });
  }
  return cachedStore;
}

// ---------------------------------------------------------------- query parsing

class GraphQLError extends Error {}

function tokenize(src) {
  const tokens = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/[\s,﻿]/.test(c)) { i += 1; continue; }
    if (c === '#') { while (i < src.length && src[i] !== '\n') i += 1; continue; }
    if (src.startsWith('...', i)) throw new GraphQLError('Fragments are not supported by the mock');
    if ('{}():[]!$=@'.includes(c)) { tokens.push({ t: 'p', v: c }); i += 1; continue; }
    if (c === '"') {
      let j = i + 1;
      let out = '';
      while (j < src.length && src[j] !== '"') {
        if (src[j] === '\\') { out += src[j + 1] ?? ''; j += 2; continue; }
        if (src[j] === '\n') throw new GraphQLError('Unterminated string');
        out += src[j];
        j += 1;
      }
      if (j >= src.length) throw new GraphQLError('Unterminated string');
      tokens.push({ t: 's', v: out });
      i = j + 1;
      continue;
    }
    const num = /^-?\d+(\.\d+)?([eE][+-]?\d+)?/.exec(src.slice(i));
    if (num) { tokens.push({ t: 'n', v: num[0] }); i += num[0].length; continue; }
    const name = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i));
    if (name) { tokens.push({ t: 'name', v: name[0] }); i += name[0].length; continue; }
    throw new GraphQLError(`Unexpected character "${c}"`);
  }
  return tokens;
}

class Parser {
  constructor(src) {
    this.tokens = tokenize(src);
    this.pos = 0;
  }
  peek() { return this.tokens[this.pos]; }
  next() {
    const tok = this.tokens[this.pos];
    if (!tok) throw new GraphQLError('Unexpected end of query');
    this.pos += 1;
    return tok;
  }
  isP(v) { const tok = this.peek(); return !!tok && tok.t === 'p' && tok.v === v; }
  expectP(v) {
    const tok = this.next();
    if (tok.t !== 'p' || tok.v !== v) throw new GraphQLError(`Expected "${v}", found "${tok.v}"`);
  }
  name() {
    const tok = this.next();
    if (tok.t !== 'name') throw new GraphQLError(`Expected a name, found "${tok.v}"`);
    return tok.v;
  }

  document() {
    const op = { varDefs: new Map(), selections: null };
    const tok = this.peek();
    if (!tok) throw new GraphQLError('Empty query');
    if (tok.t === 'name') {
      if (tok.v !== 'query') throw new GraphQLError(`Operation "${tok.v}" not supported (query only)`);
      this.next();
      if (this.peek()?.t === 'name') this.next();
      if (this.isP('(')) this.varDefinitions(op.varDefs);
    }
    op.selections = this.selectionSet();
    if (this.pos < this.tokens.length) throw new GraphQLError('Only one operation is supported');
    return op;
  }

  varDefinitions(defs) {
    this.expectP('(');
    while (!this.isP(')')) {
      this.expectP('$');
      const n = this.name();
      this.expectP(':');
      this.typeRef();
      let def;
      if (this.isP('=')) { this.next(); def = this.value(true); }
      defs.set(n, def);
    }
    this.expectP(')');
  }

  typeRef() {
    if (this.isP('[')) { this.next(); this.typeRef(); this.expectP(']'); } else this.name();
    if (this.isP('!')) this.next();
  }

  selectionSet() {
    this.expectP('{');
    const out = [];
    while (!this.isP('}')) out.push(this.field());
    this.expectP('}');
    if (out.length === 0) throw new GraphQLError('Empty selection');
    return out;
  }

  field() {
    let alias = null;
    let n = this.name();
    if (this.isP(':')) { this.next(); alias = n; n = this.name(); }
    const args = new Map();
    if (this.isP('(')) {
      this.next();
      while (!this.isP(')')) {
        const an = this.name();
        this.expectP(':');
        args.set(an, this.value(false));
      }
      this.expectP(')');
    }
    if (this.isP('@')) throw new GraphQLError('Directives are not supported by the mock');
    const selections = this.isP('{') ? this.selectionSet() : null;
    return { name: n, alias: alias ?? n, args, selections };
  }

  value(constOnly) {
    const tok = this.next();
    if (tok.t === 'p' && tok.v === '$') {
      if (constOnly) throw new GraphQLError('Variables are not allowed in a default value');
      return { kind: 'var', name: this.name() };
    }
    if (tok.t === 's') return { kind: 'string', value: tok.v };
    if (tok.t === 'n') return { kind: 'number', value: tok.v };
    if (tok.t === 'name') {
      if (tok.v === 'true' || tok.v === 'false') return { kind: 'bool', value: tok.v === 'true' };
      if (tok.v === 'null') return { kind: 'null', value: null };
      return { kind: 'enum', value: tok.v };
    }
    if (tok.t === 'p' && tok.v === '[') {
      const items = [];
      while (!this.isP(']')) items.push(this.value(constOnly));
      this.expectP(']');
      return { kind: 'list', items };
    }
    if (tok.t === 'p' && tok.v === '{') {
      const fields = new Map();
      while (!this.isP('}')) {
        const k = this.name();
        this.expectP(':');
        fields.set(k, this.value(constOnly));
      }
      this.expectP('}');
      return { kind: 'object', fields };
    }
    throw new GraphQLError(`Unexpected value "${tok.v}"`);
  }
}

/** JS value of a value node, with variables resolved. */
function resolveValue(node, vars) {
  switch (node.kind) {
    case 'var':
      if (!vars.has(node.name)) throw new GraphQLError(`Variable "$${node.name}" is not defined`);
      return vars.get(node.name);
    case 'list': return node.items.map((it) => resolveValue(it, vars));
    case 'object': {
      const o = {};
      for (const [k, v] of node.fields) o[k] = resolveValue(v, vars);
      return o;
    }
    case 'number': return Number(node.value);
    default: return node.value;
  }
}

function plainDefault(node) {
  if (node === undefined) return undefined;
  return resolveValue(node, new Map());
}

// ---------------------------------------------------------------- execution

const ROOT_FIELDS = {
  escrow: ['id'],
  escrows: ['first', 'skip', 'orderBy', 'orderDirection', 'where'],
  __type: ['name'],
};
const WHERE_KEYS = ['id', 'status', 'status_not', 'status_in', 'dao', 'beneficiary', 'signer', 'releasePath'];
const ENUM_FILTERS = { status: 'EscrowStatus', status_not: 'EscrowStatus', status_in: 'EscrowStatus', releasePath: 'ReleasePath' };
const ENTITY = 'Escrow';
const MAX_FIRST = 1000;
const DEFAULT_FIRST = 100;
const SCALARS = ['ID', 'String', 'Int', 'Float', 'Boolean', 'BigInt', 'BigDecimal', 'Bytes', 'Int8', 'Timestamp'];

/** Validates a selection against schema type `typeName` (entity fields require a sub-selection). */
function checkSelections(selections, typeName, schema, errors) {
  const fields = schema.types.get(typeName);
  for (const sel of selections) {
    if (sel.name === '__typename') continue;
    const def = fields.get(sel.name);
    if (!def) { errors.push(`Type \`${typeName}\` has no field \`${sel.name}\``); continue; }
    if (sel.args.size > 0) errors.push(`Field \`${sel.name}\` takes no arguments`);
    if (schema.types.has(def.type)) {
      if (!sel.selections) errors.push(`Field \`${sel.name}\` requires a sub-selection`);
      else checkSelections(sel.selections, def.type, schema, errors);
    } else if (sel.selections) {
      errors.push(`Scalar field \`${sel.name}\` takes no sub-selection`);
    }
  }
}

/** Projects a store entity; references (id) to Escrow are resolved in the store. */
function project(entity, selections, typeName, schema, store) {
  const fields = schema.types.get(typeName);
  const out = {};
  for (const sel of selections) {
    if (sel.name === '__typename') { out[sel.alias] = typeName; continue; }
    const def = fields.get(sel.name);
    let value = entity[sel.name] ?? null;
    if (value !== null && schema.types.has(def.type)) {
      const one = (v) => {
        const target = typeof v === 'string' ? (def.type === ENTITY ? store.get(v) : null) : v;
        return target ? project(target, sel.selections, def.type, schema, store) : null;
      };
      value = Array.isArray(value) ? value.map(one) : one(value);
    }
    out[sel.alias] = value;
  }
  return out;
}

// ---------------------------------------------------------------- introspection (__type)

function typeRefOf(def, schema) {
  const kind = schema.enums.has(def.type) ? 'ENUM' : schema.types.has(def.type) ? 'OBJECT' : 'SCALAR';
  let ref = { kind, name: def.type, ofType: null };
  if (def.list) ref = { kind: 'LIST', name: null, ofType: { kind: 'NON_NULL', name: null, ofType: ref } };
  if (def.nonNull) ref = { kind: 'NON_NULL', name: null, ofType: ref };
  return ref;
}

/** __Type description of a type or enum of the loaded schema (null if unknown). */
export function introspectType(name, schema) {
  if (schema.enums.has(name)) {
    return { kind: 'ENUM', name, fields: null, enumValues: schema.enums.get(name).map((v) => ({ name: v })) };
  }
  if (schema.types.has(name)) {
    const fields = [...schema.types.get(name)].map(([n, def]) => ({ name: n, type: typeRefOf(def, schema) }));
    return { kind: 'OBJECT', name, fields, enumValues: null };
  }
  if (SCALARS.includes(name)) return { kind: 'SCALAR', name, fields: null, enumValues: null };
  return null;
}

/** Projection of an introspection object; any unknown field is an error. */
function projectPlain(obj, selections, typeName) {
  const out = {};
  for (const sel of selections) {
    if (sel.name === '__typename') { out[sel.alias] = typeName; continue; }
    if (!Object.prototype.hasOwnProperty.call(obj, sel.name)) {
      throw new GraphQLError(`Type \`${typeName}\` has no field \`${sel.name}\``);
    }
    const v = obj[sel.name];
    if (v !== null && typeof v === 'object') {
      if (!sel.selections) throw new GraphQLError(`Field \`${sel.name}\` requires a sub-selection`);
      const sub = sel.name === 'fields' ? '__Field' : sel.name === 'enumValues' ? '__EnumValue' : '__Type';
      out[sel.alias] = Array.isArray(v) ? v.map((x) => projectPlain(x, sel.selections, sub)) : projectPlain(v, sel.selections, sub);
    } else {
      if (sel.selections && v !== null) throw new GraphQLError(`Scalar field \`${sel.name}\` takes no sub-selection`);
      out[sel.alias] = v;
    }
  }
  return out;
}

function toIntArg(value, name, { min, max }, errors) {
  if (!Number.isInteger(value) || value < min || (max !== undefined && value > max)) {
    errors.push(`Invalid argument \`${name}\`: integer between ${min} and ${max ?? '∞'} expected`);
    return null;
  }
  return value;
}

function compareValues(a, b, type) {
  if (a === b) return 0;
  if (a === null || a === undefined) return 1;
  if (b === null || b === undefined) return -1;
  if (type === 'BigInt' || type === 'Int') {
    const x = BigInt(a);
    const y = BigInt(b);
    return x < y ? -1 : x > y ? 1 : 0;
  }
  return String(a) < String(b) ? -1 : 1;
}

function escrowsQuery(sel, args, schema, store, errors) {
  const fields = schema.types.get(ENTITY);
  const statuses = schema.enums.get('EscrowStatus') ?? [];
  const first = args.first === undefined ? DEFAULT_FIRST : toIntArg(args.first, 'first', { min: 0, max: MAX_FIRST }, errors);
  const skip = args.skip === undefined ? 0 : toIntArg(args.skip, 'skip', { min: 0 }, errors);
  const orderBy = args.orderBy ?? 'id';
  if (!fields.has(orderBy)) errors.push(`Invalid argument \`orderBy\`: \`${orderBy}\` is not a field of \`${ENTITY}\``);
  const dir = args.orderDirection ?? 'asc';
  if (dir !== 'asc' && dir !== 'desc') errors.push('Invalid argument `orderDirection`: asc or desc expected');
  const where = args.where ?? {};
  if (where === null || typeof where !== 'object' || Array.isArray(where)) {
    errors.push('Invalid argument `where`: object expected');
    return null;
  }
  for (const [k, v] of Object.entries(where)) {
    if (!WHERE_KEYS.includes(k)) { errors.push(`Unknown filter \`${k}\` on \`${ENTITY}_filter\``); continue; }
    if (ENUM_FILTERS[k]) {
      const allowed = ENUM_FILTERS[k] === 'EscrowStatus' ? statuses : (schema.enums.get(ENUM_FILTERS[k]) ?? []);
      const values = k === 'status_in' ? v : [v];
      if (!Array.isArray(values) || values.some((s) => !allowed.includes(s))) {
        errors.push(`Invalid filter \`${k}\`: ${ENUM_FILTERS[k]} value expected (${allowed.join(', ')})`);
      }
    } else if (typeof v !== 'string') {
      errors.push(`Invalid filter \`${k}\`: string expected`);
    }
  }
  if (errors.length > 0) return null;

  let rows = [...store.values()].filter((e) => {
    for (const [k, v] of Object.entries(where)) {
      if (k === 'status' && e.status !== v) return false;
      if (k === 'status_not' && e.status === v) return false;
      if (k === 'status_in' && !v.includes(e.status)) return false;
      if (k === 'id' && e.id !== v) return false;
      if (k === 'releasePath' && e.releasePath !== v) return false;
      if (['dao', 'beneficiary', 'signer'].includes(k) && (e[k] ?? '').toLowerCase() !== v.toLowerCase()) return false;
    }
    return true;
  });
  const type = fields.get(orderBy).type;
  rows.sort((a, b) => {
    const c = compareValues(a[orderBy], b[orderBy], type);
    return dir === 'desc' ? -c : c;
  });
  rows = rows.slice(skip, skip + first);
  return rows.map((e) => project(e, sel.selections, ENTITY, schema, store));
}

/**
 * Runs a GraphQL query (The Graph subset) against the simulated store.
 * @param {{ query: string, variables?: object }} body
 * @param {{ store?: Map<string, object> }} [options] default store: local-sim.json fixture
 * @returns {Promise<{ data?: object, errors?: Array<{ message: string }> }>}
 */
export async function handleGraphQLRequest(body, options = {}) {
  const fail = (messages) => ({ errors: messages.map((message) => ({ message })) });
  try {
    if (!body || typeof body.query !== 'string' || body.query.trim() === '') {
      return fail(['Field `query` (string) is required']);
    }
    if (body.variables !== undefined && body.variables !== null
      && (typeof body.variables !== 'object' || Array.isArray(body.variables))) {
      return fail(['Field `variables` must be an object']);
    }
    const schema = loadSchema();
    const fields = schema.types.get(ENTITY);
    if (!fields) return fail([`Type \`${ENTITY}\` missing from schema.graphql`]);
    const store = options.store ?? defaultStore();

    const op = new Parser(body.query).document();
    const vars = new Map();
    for (const [n, def] of op.varDefs) {
      const given = body.variables && Object.prototype.hasOwnProperty.call(body.variables, n);
      vars.set(n, given ? body.variables[n] : plainDefault(def) ?? null);
    }

    const errors = [];
    // Full validation before execution (like graph-node: errors without data).
    for (const sel of op.selections) {
      if (sel.name === '__typename') continue;
      const allowed = ROOT_FIELDS[sel.name];
      if (!allowed) { errors.push(`Type \`Query\` has no field \`${sel.name}\``); continue; }
      for (const a of sel.args.keys()) {
        if (!allowed.includes(a)) errors.push(`Unknown argument \`${a}\` for \`${sel.name}\``);
      }
      if (!sel.selections) { errors.push(`Field \`${sel.name}\` requires a sub-selection`); continue; }
      if (sel.name === '__type') continue; // validated at execution time (projectPlain)
      checkSelections(sel.selections, ENTITY, schema, errors);
    }
    if (errors.length > 0) return fail(errors);

    const data = {};
    for (const sel of op.selections) {
      if (sel.name === '__typename') { data[sel.alias] = 'Query'; continue; }
      const args = {};
      for (const [k, v] of sel.args) args[k] = resolveValue(v, vars);
      if (sel.name === '__type') {
        if (typeof args.name !== 'string') { errors.push('Argument `name` (string) required for `__type`'); continue; }
        const t = introspectType(args.name, schema);
        data[sel.alias] = t ? projectPlain(t, sel.selections, '__Type') : null;
      } else if (sel.name === 'escrow') {
        if (args.id === undefined || args.id === null) { errors.push('Argument `id` required for `escrow`'); continue; }
        const e = store.get(String(args.id));
        data[sel.alias] = e ? project(e, sel.selections, ENTITY, schema, store) : null;
      } else {
        data[sel.alias] = escrowsQuery(sel, args, schema, store, errors);
      }
    }
    if (errors.length > 0) return fail(errors);
    return { data };
  } catch (err) {
    if (err instanceof GraphQLError) return fail([err.message]);
    return fail([`Mock internal error: ${err.message}`]);
  }
}

// ---------------------------------------------------------------- HTTP server

function send(res, status, payload) {
  const text = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'access-control-allow-origin': '*',
    'access-control-allow-headers': 'content-type',
    'access-control-allow-methods': 'POST, OPTIONS',
  });
  res.end(text);
}

/**
 * HTTP listener (req, res) of the mock: POST /graphql, OPTIONS (CORS), otherwise 404/405/400/413.
 * Exported so it can be tested without a socket; used as is by startMockServer.
 * @param {{ store?: Map<string, object> }} [options]
 */
export function createRequestListener({ store } = {}) {
  return (req, res) => {
    const path = (req.url ?? '').split('?')[0];
    if (req.method === 'OPTIONS') { send(res, 204, {}); return; }
    if (path !== '/graphql') { send(res, 404, { errors: [{ message: 'Unknown path: use POST /graphql' }] }); return; }
    if (req.method !== 'POST') { send(res, 405, { errors: [{ message: 'Method not allowed: POST expected' }] }); return; }
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { send(res, 413, { errors: [{ message: 'Request too large' }] }); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', async () => {
      if (res.writableEnded) return;
      let body;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        send(res, 400, { errors: [{ message: 'Invalid JSON body' }] });
        return;
      }
      send(res, 200, await handleGraphQLRequest(body, { store }));
    });
  };
}

/**
 * Starts the simulated server on 127.0.0.1 only (POST /graphql).
 * @param {{ port?: number, store?: Map<string, object> }} [options] port 0 = free port chosen by the OS
 * @returns {Promise<{ url: string, close(): Promise<void> }>}
 */
export function startMockServer({ port = DEFAULT_PORT, store } = {}) {
  const server = createServer(createRequestListener({ store }));
  return new Promise((resolvePromise, reject) => {
    server.once('error', reject);
    server.listen(port, HOST, () => {
      const { port: actual } = server.address();
      resolvePromise({
        url: `http://${HOST}:${actual}/graphql`,
        close: () => new Promise((r, j) => server.close((e) => (e ? j(e) : r()))),
      });
    });
  });
}

function invokedDirectly() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (invokedDirectly()) {
  const raw = process.env.SUBGRAPH_MOCK_PORT;
  const port = raw === undefined || raw === '' ? DEFAULT_PORT : Number(raw);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    process.stderr.write('Invalid SUBGRAPH_MOCK_PORT: integer between 0 and 65535 expected\n');
    process.exit(1);
  }
  startMockServer({ port }).then(({ url }) => {
    process.stdout.write(`Mock subgraph (local simulation): POST ${url}\n`);
  }, (err) => {
    process.stderr.write(`Could not start the mock: ${err.message}\n`);
    process.exit(1);
  });
}
