// OpSec airlock — named detection rules and masking functions.
// The expressions are assembled from fragments: this file contains no string that it would detect itself
// (safeguard: the airlock's own files never trigger a finding).
// No rule excludes a file or a folder: the only exemption is the exact-value allowlist
// (config/opsec-allowlist.json), applied by secret-scan.mjs and by the public export.

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HEX = '[0-9a-fA-F]';
const WORD = '[0-9A-Za-z_]';

/** Reserved domains (RFC 2606 / RFC 6761): by construction, no real person can have an address there. */
export const RESERVED_EMAIL_DOMAINS = ['example.com', 'example.org', 'example.net'];
export const RESERVED_EMAIL_TLDS = ['invalid', 'test', 'example', 'localhost'];

/**
 * GitHub privacy alias (<numeric id>+<login>@users.noreply.github.com): GitHub issues it to be published in commit
 * metadata in place of the real address. Exact format only; any other address on that domain stays blocking.
 */
const GITHUB_NOREPLY_ALIAS = /^\d+\+[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})@users\.noreply\.github\.com$/i;

/** True if the e-mail address belongs to a reserved domain or is a GitHub privacy alias (hence not personal). */
export function isReservedEmail(value) {
  if (GITHUB_NOREPLY_ALIAS.test(value)) return true;
  const at = value.lastIndexOf('@');
  if (at < 0) return false;
  const domain = value.slice(at + 1).toLowerCase();
  if (RESERVED_EMAIL_DOMAINS.some((d) => domain === d || domain.endsWith(`.${d}`))) return true;
  const tld = domain.split('.').pop();
  return RESERVED_EMAIL_TLDS.includes(tld);
}

/**
 * BIP-39 English word list (2048 words), stored base64-encoded so that no file of the repository contains it in
 * clear (some of its words would trip the export's vocabulary rules). The test compares it with the list of the
 * ethers library.
 */
const BIP39 = new Set(
  Buffer.from(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'bip39-english.b64'), 'utf8'), 'base64')
    .toString('utf8')
    .split('\n'),
);
export const BIP39_WORD_COUNT = BIP39.size;

/** Longest run of consecutive BIP-39 words in a space-separated candidate. */
function longestBip39Run(candidate) {
  let best = 0;
  let run = 0;
  for (const w of candidate.split(' ')) {
    run = BIP39.has(w) ? run + 1 : 0;
    if (run > best) best = run;
  }
  return best;
}

const USERS_DIR = ['', 'Users', ''].join('/');

/**
 * Rules applied to content (line by line) and to metadata (author, committer, message).
 * Each rule: { id, description, regex (global), accept?(value) }.
 */
export const CONTENT_RULES = [
  {
    id: 'PRIVATE_KEY_HEX64',
    description: '64-character hexadecimal value (possible private key), with or without 0x prefix',
    regex: new RegExp(`(?<!${WORD})(?:0x)?${HEX}{64}(?!${WORD})`, 'g'),
  },
  {
    id: 'SK_OR_V1_TOKEN',
    description: 'sk-or-v1 style API token',
    regex: new RegExp(`(?<![0-9A-Za-z])${['sk', 'or', 'v1'].join('-')}-[0-9A-Za-z]{20,}`, 'g'),
  },
  {
    id: 'SK_API_TOKEN',
    description: 'sk- style API token',
    regex: new RegExp(`(?<![0-9A-Za-z])sk-(?!or-v1-)(?:proj-)?[0-9A-Za-z_-]{20,}`, 'g'),
  },
  {
    id: 'GOOGLE_AIZA',
    description: 'Google API key',
    regex: new RegExp(`(?<![0-9A-Za-z])${'A'}${'Iza'}[0-9A-Za-z_-]{35}(?![0-9A-Za-z_-])`, 'g'),
  },
  {
    id: 'GITHUB_GHP',
    description: 'GitHub personal access token',
    regex: new RegExp(`(?<![0-9A-Za-z])${'gh'}${'p_'}[0-9A-Za-z]{36}(?![0-9A-Za-z])`, 'g'),
  },
  {
    id: 'ETHERSCAN_API_KEY',
    description: 'Etherscan API key (34 upper-case letters and digits, at least one of each)',
    regex: new RegExp(`(?<![0-9A-Za-z_-])(?=[0-9A-Z]*[0-9])(?=[0-9A-Z]*[A-Z])[0-9A-Z]{34}(?![0-9A-Za-z_-])`, 'g'),
  },
  {
    id: 'RPC_URL_WITH_KEY',
    description: 'RPC URL carrying an API key in its path (/v2/<key>, /v3/<key>)',
    regex: new RegExp(`https?:\\/\\/[^\\s"'<>/]+\\/v[23]\\/[0-9A-Za-z_-]{16,}`, 'g'),
  },
  {
    id: 'BIP39_MNEMONIC',
    description: 'recovery phrase: 12 or more consecutive BIP-39 words',
    regex: new RegExp(`(?<![A-Za-z])[a-z]{3,8}(?: [a-z]{3,8}){11,}(?![A-Za-z])`, 'g'),
    accept: (value) => longestBip39Run(value) >= 12,
  },
  {
    id: 'LOCAL_PATH_USERS',
    description: 'personal local path (macOS user folder)',
    regex: new RegExp(`${USERS_DIR.replace(/\//g, '\\/')}[A-Za-z0-9._-]+`, 'g'),
  },
  {
    id: 'EMAIL',
    description: 'e-mail address (outside RFC 2606 / RFC 6761 reserved domains)',
    regex: /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}(?![A-Za-z0-9-])/g,
    accept: (value) => !isReservedEmail(value),
  },
];

/** Rule applied to paths: committed .env file (.env.example / .env.sample templates are allowed). */
export const PATH_RULES = [
  {
    id: 'DOTENV_FILE',
    description: 'committed .env file',
    test(path) {
      const base = path.split('/').pop();
      if (!/^\.env(?:\..+)?$/.test(base)) return false;
      return !/^\.env\.(?:example|sample|template)$/i.test(base);
    },
  },
];

export const RULE_IDS = [...CONTENT_RULES.map((r) => r.id), ...PATH_RULES.map((r) => r.id)];

/** Detections in a line of text: [{ rule, value, column }]. The raw value never leaves a report. */
export function findInText(text) {
  const out = [];
  for (const rule of CONTENT_RULES) {
    rule.regex.lastIndex = 0;
    for (const m of String(text).matchAll(rule.regex)) {
      if (rule.accept && !rule.accept(m[0])) continue;
      out.push({ rule: rule.id, value: m[0], column: m.index + 1 });
    }
  }
  return out;
}

/** Path rules triggered by a file path. */
export function findInPath(path) {
  return PATH_RULES.filter((r) => r.test(path)).map((r) => ({ rule: r.id, value: path }));
}

/** Normalization for allowlist comparison: lowercase, no 0x prefix. */
export function normalizeValue(value) {
  return String(value).trim().toLowerCase().replace(/^0x/, '');
}

/**
 * Masks a value: never the full value. Keeps at most 4 leading and 2 trailing characters, plus the length.
 * An e-mail address is masked part by part (initial of the user and of the domain).
 */
export function maskValue(value) {
  const v = String(value);
  if (/^[^@\s]+@[^@\s]+$/.test(v)) {
    const [local, domain] = v.split('@');
    const tld = domain.includes('.') ? domain.slice(domain.lastIndexOf('.')) : '';
    return `${local[0]}***@${domain[0]}***${tld}`;
  }
  if (v.length <= 8) return `${v[0] ?? ''}${'*'.repeat(Math.max(v.length - 1, 0))}`;
  const head = v.length >= 24 ? 4 : 2;
  return `${v.slice(0, head)}…${v.slice(-2)} (${v.length} chars)`;
}

/** Masks every detection in free text (useful to print an error message without leaking). */
export function maskText(text) {
  let out = String(text);
  for (const f of findInText(out)) out = out.split(f.value).join(maskValue(f.value));
  return out;
}
