/**
 * Deterministic, lossless math-first parser for worked solutions (structured + legacy 8-stage)
 * and conservative detector for redundant inline SOURCE / CONTEXT blocks in Instructional Guides.
 */

export type SolutionStep = {
  math: string;
  why: string;
};

export type SolutionNote = {
  heading: string;
  body: string;
};

export type ParsedWorkedSolution = {
  steps: SolutionStep[];
  body: string;
  answer: string;
  trap: string;
  notes: SolutionNote[];
  fromStructured: boolean;
};

export type GuideSegment =
  | { kind: 'normal'; markdown: string }
  | { kind: 'collapsed_dump'; title: string; markdown: string };

const HEADING_KIND_MAP: [RegExp, 'note' | 'solution' | 'answer' | 'trap', string][] = [
  [/^(?:source(?:\s*\/\s*context)?|context|provenance)$/i, 'note', 'Source / Context'],
  [/^(?:original\s+question|problem(?:\s+statement)?|establish\s+the\s+problem)$/i, 'note', 'Original Question'],
  [/^(?:given\s*(?:\/|&|and)\s*find|given|find|prepare(?:\s+the)?\s+inputs|setup)$/i, 'note', 'Given / Find'],
  [/^(?:method\s+selection|method|strategy|approach|recognize\s+the\s+technique|governing\s+principle)$/i, 'note', 'Method Selection'],
  [/^(?:solution|worked\s+solution|step-by-step\s+solution|execute(?:\s+step\s+by\s+step)?|derivation|calculation)$/i, 'solution', 'Solution'],
  [/^(?:answer|final\s+answer|result|final\s+result)$/i, 'answer', 'Answer'],
  [/^(?:verification|verify|sanity\s+check|check|interpretation|interpret(?:\s+the)?\s+result|reusable\s+method|extract\s+the\s+reusable\s+method|key\s+takeaway)$/i, 'note', 'Verification'],
  [/^(?:⚠\s*)?(?:common\s+traps?|traps?|check\s*\/\s*trap|common\s+mistakes?|pitfalls?)$/i, 'trap', 'Common Trap'],
];

const HEADING_LINE_RE =
  /^\s*(?:#{1,6}\s+(?:\d+\.\s*)?([^:\n]+?)(?:\s*:\s*(.*))?$|(?:\d+\.\s*)?\*\*\s*(?:\d+\.\s*)?([^*:\n]+?)\s*(?::\s*)?\*\*\s*(?:(?::|—|–|-)\s*)?(.*)$)/;

const NUMBERED_ITEM_RE = /^\s*(?:(?:\d+[.)])|[-*•])\s+(.*)$/;
const STEP_PREFIX_RE = /^\s*(?:\*\*)?(?:step\s*\d+(?:\s*\([^)]*\))?)\s*(?::|—|–|-)\s*(?:\*\*)?\s*(.*)$/i;
const GFM_SEP_ROW_RE = /^\s*\|(?:\s*:?-{3,}:?\s*\|)+\s*$/;

function classifyHeading(rawLabel: string): { kind: 'note' | 'solution' | 'answer' | 'trap'; canonical: string } | null {
  let cleaned = (rawLabel || '').replace(/[*_`]+/g, '').trim();
  cleaned = cleaned.replace(/^\d+\.\s*/, '').trim().replace(/:$/, '').trim();
  for (const [pat, kind, canonical] of HEADING_KIND_MAP) {
    if (pat.test(cleaned)) {
      return { kind, canonical };
    }
  }
  return null;
}

function hasMath(text: string): boolean {
  return text.includes('$') || text.includes('\\(') || text.includes('\\[');
}

function splitTopLevelPipes(line: string): string[] | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith('|') || !trimmed.endsWith('|')) return null;
  const cells: string[] = [];
  let buf = '';
  let inCode = false;
  let inMath: false | '$' | '$$' = false;

  for (let i = 1; i < trimmed.length - 1; i++) {
    const ch = trimmed[i];
    if (ch === '\\' && !inCode && i + 1 < trimmed.length - 1) {
      const nxt = trimmed[i + 1];
      if (nxt === '|') {
        buf += '|';
        i += 1;
        continue;
      }
      buf += ch + nxt;
      i += 1;
      continue;
    }
    if (!inMath && ch === '`') {
      inCode = !inCode;
      buf += ch;
      continue;
    }
    if (!inCode && ch === '$') {
      const isDouble = i + 1 < trimmed.length - 1 && trimmed[i + 1] === '$';
      if (!inMath) {
        inMath = isDouble ? '$$' : '$';
        buf += isDouble ? '$$' : '$';
        if (isDouble) i += 1;
        continue;
      }
      if (inMath === '$$' && isDouble) {
        inMath = false;
        buf += '$$';
        i += 1;
        continue;
      }
      if (inMath === '$' && !isDouble) {
        inMath = false;
        buf += '$';
        continue;
      }
    }
    if (!inCode && !inMath && ch === '|') {
      cells.push(buf.trim());
      buf = '';
      continue;
    }
    buf += ch;
  }
  cells.push(buf.trim());
  return cells;
}

function extractMathWhyTable(text: string): { steps: SolutionStep[]; remainder: string } {
  const lines = text.split('\n');
  const steps: SolutionStep[] = [];
  const remainder: string[] = [];
  let i = 0;
  let inFence = false;
  let foundTable = false;

  while (i < lines.length) {
    const line = lines[i];
    if (/^\s*(?:`{3,}|~{3,})/.test(line)) {
      inFence = !inFence;
      remainder.push(line);
      i += 1;
      continue;
    }
    if (!inFence && i + 1 < lines.length && GFM_SEP_ROW_RE.test(lines[i + 1])) {
      const headers = splitTopLevelPipes(line);
      if (headers && headers.length === 2) {
        const h0 = headers[0].replace(/[*_`]+/g, '').trim().toLowerCase();
        const h1 = headers[1].replace(/[*_`]+/g, '').trim().toLowerCase();
        if (h0 === 'math' && h1 === 'why') {
          foundTable = true;
          i += 2;
          while (i < lines.length) {
            const cells = splitTopLevelPipes(lines[i]);
            if (!cells || cells.length !== 2) break;
            const mCell = cells[0].trim();
            const wCell = cells[1].trim();
            if (mCell || wCell) {
              steps.push({ math: mCell, why: wCell });
            }
            i += 1;
          }
          continue;
        }
      }
    }
    remainder.push(line);
    i += 1;
  }

  if (!foundTable) return { steps: [], remainder: text };
  return { steps, remainder: remainder.join('\n').trim() };
}

function findOutsideMathDelimiter(
  text: string,
  delimiters: string[],
): { pos: number; delim: string } | null {
  let inCode = false;
  let inMath: false | '$' | '$$' = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\\' && !inCode && i + 1 < text.length) {
      i += 1;
      continue;
    }
    if (!inMath && ch === '`') {
      inCode = !inCode;
      continue;
    }
    if (!inCode && ch === '$') {
      const isDouble = text[i + 1] === '$';
      if (!inMath) {
        inMath = isDouble ? '$$' : '$';
        if (isDouble) i += 1;
        continue;
      }
      if (inMath === '$$' && isDouble) {
        inMath = false;
        i += 1;
        continue;
      }
      if (inMath === '$' && !isDouble) {
        inMath = false;
        continue;
      }
    }
    if (!inCode && !inMath) {
      for (const delim of delimiters) {
        if (text.startsWith(delim, i)) {
          return { pos: i, delim };
        }
      }
    }
  }
  return null;
}

function splitSingleStepLine(text: string): SolutionStep | null {
  const cleaned = text.trim();
  if (!cleaned || !hasMath(cleaned)) return null;

  const boldLead = cleaned.match(/^\*\*([^*]+?)\*\*\s*(?::|—|–|-)\s*([\s\S]+)$/);
  if (boldLead) {
    const left = boldLead[1].trim().replace(/:$/, '').trim();
    const right = boldLead[2].trim();
    if (hasMath(right) && !hasMath(left)) return { math: right, why: left };
    if (hasMath(left) && !hasMath(right)) return { math: left, why: right };
  }

  const dashHit = findOutsideMathDelimiter(cleaned, [' — ', ' – ', ' -- ', ' - ']);
  if (dashHit) {
    const left = cleaned.slice(0, dashHit.pos).trim();
    const right = cleaned.slice(dashHit.pos + dashHit.delim.length).trim();
    if (left && right) {
      const leftMath = hasMath(left);
      const rightMath = hasMath(right);
      if (leftMath && !rightMath) return { math: left, why: right };
      if (rightMath && !leftMath) return { math: right, why: left };
      if (leftMath && rightMath && left.startsWith('$') && left.length <= right.length * 2.5) {
        return { math: left, why: right };
      }
    }
  }

  const colonHit = findOutsideMathDelimiter(cleaned, [': ']);
  if (colonHit) {
    const left = cleaned.slice(0, colonHit.pos).trim();
    const right = cleaned.slice(colonHit.pos + colonHit.delim.length).trim();
    if (left && right && left.length <= 90 && !hasMath(left) && hasMath(right)) {
      return { math: right, why: left.replace(/^\*\*|\*\*$/g, '').trim() };
    }
  }

  return null;
}

function extractStepsFromBody(body: string): { steps: SolutionStep[]; remainder: string } {
  const stripped = body.trim();
  if (!stripped) return { steps: [], remainder: '' };

  const fromTable = extractMathWhyTable(stripped);
  if (fromTable.steps.length > 0) return fromTable;

  if (stripped.includes('```') || stripped.includes('~~~')) {
    return { steps: [], remainder: stripped };
  }

  const lines = stripped.split('\n');
  const items: string[] = [];
  let currentItem: string[] = [];
  let inDisplay = false;
  let allLinesInItems = true;

  for (const rawLine of lines) {
    const s = rawLine.trim();
    if (!s) {
      if (currentItem.length > 0 && inDisplay) currentItem.push(rawLine);
      continue;
    }
    if (s === '$$') {
      inDisplay = !inDisplay;
      if (currentItem.length > 0) {
        currentItem.push(rawLine);
      } else {
        allLinesInItems = false;
        break;
      }
      continue;
    }
    if (inDisplay) {
      currentItem.push(rawLine);
      continue;
    }
    const mNum = rawLine.match(NUMBERED_ITEM_RE);
    const mStep = rawLine.match(STEP_PREFIX_RE);
    if (mNum || mStep) {
      if (currentItem.length > 0) {
        items.push(currentItem.join('\n').trim());
      }
      let firstPart = (mNum ? mNum[1] : mStep![1]) || '';
      if (mNum) {
        const mInner = firstPart.match(STEP_PREFIX_RE);
        if (mInner && mInner[1].trim()) firstPart = mInner[1];
      }
      currentItem = [firstPart.trim()];
    } else if (currentItem.length > 0) {
      currentItem.push(s);
    } else {
      allLinesInItems = false;
      break;
    }
  }
  if (currentItem.length > 0) items.push(currentItem.join('\n').trim());

  if (allLinesInItems && !inDisplay && items.length >= 2) {
    const extracted: SolutionStep[] = [];
    let ok = true;
    for (const item of items) {
      if (item.includes('\n') && item.includes('$$')) {
        const dm = item.match(/\$\$([\s\S]*?)\$\$/);
        if (dm && dm.index !== undefined) {
          const mathExpr = `$$${dm[1].trim()}$$`;
          const prose = (item.slice(0, dm.index) + ' ' + item.slice(dm.index + dm[0].length))
            .replace(/\s+/g, ' ')
            .trim()
            .replace(/:$/, '')
            .replace(/^\*\*|\*\*$/g, '')
            .trim();
          if (prose) {
            extracted.push({ math: mathExpr, why: prose });
            continue;
          }
        }
      }
      const parsed = splitSingleStepLine(item.replace(/\n/g, ' '));
      if (!parsed) {
        ok = false;
        break;
      }
      extracted.push(parsed);
    }
    if (ok && extracted.length >= 2) {
      return { steps: extracted, remainder: '' };
    }
  }

  // Try display math blocks $$...$$ paired with short rationale lines
  const blocks: { kind: 'math' | 'text'; content: string }[] = [];
  let buf: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const s = lines[i].trim();
    if (s === '$$') {
      if (buf.length) {
        const txt = buf.join('\n').trim();
        if (txt) blocks.push({ kind: 'text', content: txt });
        buf = [];
      }
      const mathLines = ['$$'];
      i += 1;
      while (i < lines.length) {
        mathLines.push(lines[i]);
        if (lines[i].trim() === '$$') {
          i += 1;
          break;
        }
        i += 1;
      }
      blocks.push({ kind: 'math', content: mathLines.join('\n').trim() });
      continue;
    }
    if (s.startsWith('$$') && s.endsWith('$$') && s.length > 4) {
      if (buf.length) {
        const txt = buf.join('\n').trim();
        if (txt) blocks.push({ kind: 'text', content: txt });
        buf = [];
      }
      blocks.push({ kind: 'math', content: s });
      i += 1;
      continue;
    }
    buf.push(lines[i]);
    i += 1;
  }
  if (buf.length) {
    const txt = buf.join('\n').trim();
    if (txt) blocks.push({ kind: 'text', content: txt });
  }

  const mathBlockCount = blocks.filter((b) => b.kind === 'math').length;
  if (mathBlockCount >= 2) {
    const paired: SolutionStep[] = [];
    let idx = 0;
    let cleanPairing = true;
    while (idx < blocks.length) {
      const cur = blocks[idx];
      if (cur.kind === 'text' && idx + 1 < blocks.length && blocks[idx + 1].kind === 'math') {
        const why = cur.content.replace(/\s+/g, ' ').trim().replace(/:$/, '').trim();
        if (why.length > 200) {
          cleanPairing = false;
          break;
        }
        paired.push({ math: blocks[idx + 1].content, why });
        idx += 2;
        continue;
      }
      if (cur.kind === 'math' && idx + 1 < blocks.length && blocks[idx + 1].kind === 'text') {
        const why = blocks[idx + 1].content
          .replace(/\s+/g, ' ')
          .trim()
          .replace(/^(?:—|–|-)\s*/, '');
        if (why.length > 200) {
          cleanPairing = false;
          break;
        }
        paired.push({ math: cur.content, why });
        idx += 2;
        continue;
      }
      cleanPairing = false;
      break;
    }
    if (cleanPairing && paired.length >= 2) {
      return { steps: paired, remainder: '' };
    }
  }

  return { steps: [], remainder: stripped };
}

export function parseWorkedSolution(opts: {
  solution?: string | null;
  solutionSteps?: SolutionStep[] | null;
  answerSummary?: string | null;
  commonTrap?: string | null;
  expectedAnswer?: string | null;
}): ParsedWorkedSolution {
  const rawSol = (opts.solution || '').trim();
  const structured = (opts.solutionSteps || []).filter(
    (s) => s && (String(s.math || '').trim() || String(s.why || '').trim()),
  );
  const explicitAnswer = (opts.answerSummary || '').trim();
  const explicitTrap = (opts.commonTrap || '').trim();

  const sections: { kind: 'note' | 'solution' | 'answer' | 'trap'; heading: string; body: string }[] = [];
  const prefaceLines: string[] = [];
  let curKind: 'note' | 'solution' | 'answer' | 'trap' | null = null;
  let curHeading = '';
  let curLines: string[] = [];
  let inFence = false;
  let inDisplay = false;

  for (const line of rawSol.split('\n')) {
    const s = line.trim();
    if (/^\s*(?:`{3,}|~{3,})/.test(line) && !inDisplay) {
      inFence = !inFence;
    } else if (!inFence && s === '$$') {
      inDisplay = !inDisplay;
    }

    if (!inFence && !inDisplay) {
      const m = line.match(HEADING_LINE_RE);
      if (m) {
        const rawLabel = m[1] !== undefined ? m[1] : m[3];
        const inlineRest = (m[1] !== undefined ? m[2] : m[4]) || '';
        const classified = classifyHeading(rawLabel || '');
        if (classified) {
          if (curKind) {
            sections.push({ kind: curKind, heading: curHeading, body: curLines.join('\n').trim() });
          }
          curKind = classified.kind;
          curHeading = classified.canonical;
          curLines = inlineRest.trim() ? [inlineRest.trim()] : [];
          continue;
        }
      }
    }

    if (!curKind) {
      prefaceLines.push(line);
    } else {
      curLines.push(line);
    }
  }
  if (curKind) {
    sections.push({ kind: curKind, heading: curHeading, body: curLines.join('\n').trim() });
  }

  const notes: SolutionNote[] = [];
  const solParts: string[] = [];
  const answerParts: string[] = [];
  const trapParts: string[] = [];

  const preface = prefaceLines.join('\n').trim();
  if (sections.length > 0) {
    if (preface) solParts.push(preface);
    for (const sec of sections) {
      if (!sec.body) continue;
      if (sec.kind === 'solution') solParts.push(sec.body);
      else if (sec.kind === 'answer') answerParts.push(sec.body);
      else if (sec.kind === 'trap') trapParts.push(sec.body);
      else notes.push({ heading: sec.heading, body: sec.body });
    }
  } else if (rawSol) {
    solParts.push(rawSol);
  }

  let answer = explicitAnswer || answerParts.join('\n').trim();
  if (!answer && (opts.expectedAnswer || '').trim()) {
    answer = `\`${opts.expectedAnswer!.trim()}\``;
  }
  const trap = explicitTrap || trapParts.join('\n').trim();

  if (structured.length > 0) {
    return {
      steps: structured.map((s) => ({ math: String(s.math || '').trim(), why: String(s.why || '').trim() })),
      body: '',
      answer,
      trap,
      notes,
      fromStructured: true,
    };
  }

  const combinedBody = solParts.filter(Boolean).join('\n\n').trim();
  if (combinedBody) {
    const { steps, remainder } = extractStepsFromBody(combinedBody);
    return {
      steps,
      body: remainder,
      answer,
      trap,
      notes,
      fromStructured: false,
    };
  }

  return {
    steps: [],
    body: '',
    answer,
    trap,
    notes,
    fromStructured: false,
  };
}

const SOURCE_DUMP_START_RE =
  /^\s*(?:#{1,6}\s+(?:\d+\.\s*)?|\*\*\s*(?:\d+\.\s*)?)SOURCE\s*\/\s*CONTEXT\b/i;

/**
 * Conservatively detect explicit legacy inline `SOURCE / CONTEXT` quiz-dump blocks inside
 * an Instructional Guide reading card so they can be collapsed cleanly without altering stored markdown.
 */
export function splitRedundantSourceDumps(markdown: string): GuideSegment[] {
  if (!markdown || !/SOURCE\s*\/\s*CONTEXT/i.test(markdown)) {
    return [{ kind: 'normal', markdown }];
  }
  const lines = markdown.split('\n');
  const segments: GuideSegment[] = [];
  let normalBuf: string[] = [];
  let dumpBuf: string[] = [];
  let inDump = false;
  let dumpTitle = 'Imported source / quiz notes';
  let inFence = false;
  let inDisplay = false;

  const flushNormal = () => {
    const text = normalBuf.join('\n').trim();
    if (text) segments.push({ kind: 'normal', markdown: text });
    normalBuf = [];
  };
  const flushDump = () => {
    const text = dumpBuf.join('\n').trim();
    if (text) segments.push({ kind: 'collapsed_dump', title: dumpTitle, markdown: text });
    dumpBuf = [];
  };

  for (const line of lines) {
    const s = line.trim();
    if (/^\s*(?:`{3,}|~{3,})/.test(line) && !inDisplay) {
      inFence = !inFence;
    } else if (!inFence && s === '$$') {
      inDisplay = !inDisplay;
    }

    if (!inFence && !inDisplay) {
      if (!inDump && SOURCE_DUMP_START_RE.test(line)) {
        flushNormal();
        inDump = true;
        dumpTitle = 'Imported source / quiz dump';
        dumpBuf = [line];
        continue;
      }
      if (inDump && /^#{1,3}\s+/.test(line) && !SOURCE_DUMP_START_RE.test(line)) {
        // Check if this heading is part of the same 8-stage dump or a new instructional topic
        const headingLabel = line.replace(/^#{1,3}\s+/, '');
        if (!classifyHeading(headingLabel)) {
          flushDump();
          inDump = false;
          normalBuf.push(line);
          continue;
        }
      }
    }

    if (inDump) dumpBuf.push(line);
    else normalBuf.push(line);
  }

  if (inDump) flushDump();
  else flushNormal();

  return segments.length ? segments : [{ kind: 'normal', markdown }];
}
