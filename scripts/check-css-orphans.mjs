#!/usr/bin/env node
/**
 * Checks that every CSS class token emitted by apps/web/public/app.js and
 * apps/web/public/index.html is defined in apps/web/public/styles.css.
 *
 * Exits with code 0 when orphan count is 0, and code 1 otherwise.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cssPath = resolve(rootDir, 'apps/web/public/styles.css');
const htmlPath = resolve(rootDir, 'apps/web/public/index.html');
const jsPath = resolve(rootDir, 'apps/web/public/app.js');

const cssSource = readFileSync(cssPath, 'utf8');
const htmlSource = readFileSync(htmlPath, 'utf8');
const jsSource = readFileSync(jsPath, 'utf8');

function extractDefinedClasses(css) {
  // Strip block comments and quoted strings
  const cleaned = css
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, ' ');

  const defined = new Set();
  const addSelectors = (selText) => {
    const re = /\.([a-zA-Z_][a-zA-Z0-9_-]*)/g;
    let m;
    while ((m = re.exec(selText)) !== null) {
      defined.add(m[1]);
    }
  };

  // Brace-aware walk: only inspect selector preambles before '{'; recurse into @media/@supports/@layer/@container blocks
  const parseBlock = (src, start, end) => {
    let i = start;
    while (i < end) {
      const openIdx = src.indexOf('{', i);
      if (openIdx === -1 || openIdx >= end) break;
      const preamble = src.slice(i, openIdx).trim();
      // Find matching '}'
      let depth = 1;
      let j = openIdx + 1;
      while (j < end && depth > 0) {
        if (src[j] === '{') depth += 1;
        else if (src[j] === '}') depth -= 1;
        j += 1;
      }
      const closeIdx = j - 1;
      if (/^@(?:media|supports|layer|container|document)\b/i.test(preamble)) {
        parseBlock(src, openIdx + 1, closeIdx);
      } else if (!preamble.startsWith('@')) {
        // Strip any stray preceding ';' from @import/@charset
        const lastSemi = preamble.lastIndexOf(';');
        addSelectors(lastSemi >= 0 ? preamble.slice(lastSemi + 1) : preamble);
      }
      i = j;
    }
  };

  parseBlock(cleaned, 0, cleaned.length);
  return defined;
}

function isValidClassToken(tok) {
  return /^[a-z][a-z0-9-]*$/.test(tok) && tok.includes('-');
}

function extractClassTokensFromExpr(expr, into) {
  // Strip comparison operands (e.g. `formId === 'purchase-form'` or `!== 'foo'`) so condition literals aren't mistaken for emitted classes
  const stripped = expr.replace(/[!=]==?\s*(?:'[^']*'|"[^"]*")/g, '');
  // Extract single/double-quoted string literals inside ${ ... } expressions
  const strRe = /'([^']*)'|"([^"]*)"/g;
  let m;
  while ((m = strRe.exec(stripped)) !== null) {
    const val = m[1] ?? m[2] ?? '';
    for (const tok of val.split(/\s+/)) {
      if (isValidClassToken(tok)) into.add(tok);
    }
  }
}

function extractClassAttrTokens(source, into) {
  // Match class="..." where ... may contain balanced ${...} template interpolations
  const startRe = /\bclass\s*=\s*"/g;
  let m;
  while ((m = startRe.exec(source)) !== null) {
    let i = m.index + m[0].length;
    let buf = '';
    while (i < source.length) {
      const ch = source[i];
      if (ch === '"' && source[i - 1] !== '\\') {
        break;
      }
      if (ch === '$' && source[i + 1] === '{') {
        // Flush static buffer before interpolation
        for (const tok of buf.split(/\s+/)) {
          if (isValidClassToken(tok)) into.add(tok);
        }
        buf = '';
        i += 2;
        let depth = 1;
        let expr = '';
        while (i < source.length && depth > 0) {
          if (source[i] === '{') depth += 1;
          else if (source[i] === '}') depth -= 1;
          if (depth > 0) expr += source[i];
          i += 1;
        }
        extractClassTokensFromExpr(expr, into);
        continue;
      }
      buf += ch;
      i += 1;
    }
    for (const tok of buf.split(/\s+/)) {
      if (isValidClassToken(tok)) into.add(tok);
    }
  }
}

function extractJsDomClassTokens(js, into) {
  // className = '...' / "..."
  const classNameRe = /\.className\s*=\s*['"]([^'"]+)['"]/g;
  let m;
  while ((m = classNameRe.exec(js)) !== null) {
    for (const tok of m[1].split(/\s+/)) {
      if (isValidClassToken(tok)) into.add(tok);
    }
  }
  // classList.add / remove / toggle / contains / replace
  const classListRe = /\.classList\.(?:add|remove|toggle|contains|replace)\(([^)]+)\)/g;
  while ((m = classListRe.exec(js)) !== null) {
    extractClassTokensFromExpr(m[1], into);
  }
}

const definedClasses = extractDefinedClasses(cssSource);
const usedClasses = new Set();

extractClassAttrTokens(htmlSource, usedClasses);
extractClassAttrTokens(jsSource, usedClasses);
extractJsDomClassTokens(jsSource, usedClasses);

// Identify JS-only selector hooks (classes queried by JS but never styled, e.g. click handlers)
const orphans = [...usedClasses].filter((cls) => !definedClasses.has(cls)).sort();

console.log(`Defined CSS classes: ${definedClasses.size}`);
console.log(`Used compound classes (HTML + JS): ${usedClasses.size}`);
console.log(`Orphaned classes (used but not defined in styles.css): ${orphans.length}`);

if (orphans.length > 0) {
  for (const cls of orphans) {
    console.log(`  - ${cls}`);
  }
  process.exitCode = 1;
}
