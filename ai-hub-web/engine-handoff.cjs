'use strict';

const HANDOFF_BLOCK_RE = /<cross-engine-handoff\b[^>]*>[\s\S]*?<\/cross-engine-handoff>\s*/gi;
// Agent-only blocks injected by AI Hub; never part of what the user actually typed.
const HIDDEN_PROMPT_BLOCKS_RE = /<(cross-engine-handoff|ai-hub-instructions|turn-context|ai-hub-lessons|ai-hub-project-map|ai-hub-verify|ai-hub-scratch)\b[^>]*>[\s\S]*?<\/\1>\s*/gi;

function stripCrossEngineHandoff(text) {
  return String(text || '').replace(HANDOFF_BLOCK_RE, '').trim();
}

function stripHiddenPromptBlocks(text) {
  return String(text || '').replace(HIDDEN_PROMPT_BLOCKS_RE, '').trim();
}

function isCrossFamilySwitch({ resume, sessionId, requestedEngineId, isOpencodeSessionId }) {
  if (!resume || !sessionId || !requestedEngineId) return false;
  const sourceIsOpencode = typeof isOpencodeSessionId === 'function'
    ? !!isOpencodeSessionId(sessionId)
    : /^ses_[A-Za-z0-9_-]+$/.test(String(sessionId).trim());
  const targetIsOpencode = requestedEngineId === 'opencode-server';
  return sourceIsOpencode !== targetIsOpencode;
}

function truncateMiddle(text, maxChars) {
  const s = String(text || '').trim();
  if (!maxChars || s.length <= maxChars) return s;
  const headLen = Math.floor(maxChars * 0.65);
  const tailLen = Math.max(0, maxChars - headLen - 24);
  return `${s.slice(0, headLen).trimEnd()}\n...[trimmed ${s.length - headLen - tailLen} chars]...\n${s.slice(s.length - tailLen).trimStart()}`;
}

function extractMessageParts(msg) {
  if (!msg || (msg.role !== 'user' && msg.role !== 'assistant')) return null;
  if (msg.role === 'user' && msg.metadata?.userVisible === false) return null;
  const parts = Array.isArray(msg.content) ? msg.content : [];
  const textChunks = [];
  const toolNames = [];
  for (const part of parts) {
    if (!part || typeof part !== 'object') continue;
    if (part.type === 'text' && typeof part.text === 'string') {
      const cleaned = stripHiddenPromptBlocks(part.text);
      if (cleaned) textChunks.push(cleaned);
    } else if (part.type === 'toolRequest') {
      const name = part.toolCall?.value?.name || part.name || '';
      if (name) toolNames.push(String(name));
    }
  }
  return { text: textChunks.join('\n').trim(), toolNames };
}

// Collapse each engine turn into: user request + final assistant text + one compact tool tag.
// Tool-only intermediate steps (dozens of reads/greps) carry no value for the next engine.
function buildEntries(conversation, maxMessageChars) {
  const entries = [];
  let pending = null; // current assistant run
  const flush = () => {
    if (!pending) return;
    const tools = Array.from(new Set(pending.tools)).slice(0, 6);
    let body = pending.texts.length ? pending.texts[pending.texts.length - 1] : '';
    if (tools.length) body = body ? `${body}\n[Tools used: ${tools.join(', ')}]` : `[Tools used: ${tools.join(', ')}]`;
    if (body) entries.push({ role: 'Assistant', text: truncateMiddle(body, maxMessageChars) });
    pending = null;
  };
  for (const msg of conversation) {
    const parsed = extractMessageParts(msg);
    if (!parsed) continue;
    if (msg.role === 'assistant') {
      if (!pending) pending = { texts: [], tools: [] };
      if (parsed.text) pending.texts.push(parsed.text);
      pending.tools.push(...parsed.toolNames);
      continue;
    }
    if (!parsed.text) continue; // tool results / hidden runtime context
    flush();
    entries.push({ role: 'User', text: truncateMiddle(parsed.text, maxMessageChars) });
  }
  flush();
  return entries;
}

function buildCrossEngineHandoffContext({
  sourceSessionId = '',
  fromFamily = 'goose',
  toEngineId = 'opencode-server',
  detail = null,
  maxTotalChars = 6000,
  maxMessageChars = 900
} = {}) {
  const conversation = Array.isArray(detail?.conversation) ? detail.conversation : [];
  const entries = buildEntries(conversation, maxMessageChars);
  if (entries.length === 0) return '';

  const formatted = entries.map(e => `[${e.role}]: ${e.text}`);
  const selected = [];
  let usedChars = 0;

  // Keep the most recent turns within budget
  for (let i = formatted.length - 1; i >= 0; i--) {
    const line = formatted[i];
    if (selected.length > 0 && usedChars + line.length + 2 > maxTotalChars) break;
    if (selected.length === 0 && line.length > maxTotalChars) {
      selected.unshift(truncateMiddle(line, maxTotalChars));
      usedChars = selected[0].length;
      break;
    }
    selected.unshift(line);
    usedChars += line.length + 2;
  }

  // If earlier turns were omitted, include a compact anchor of the initial user request
  const omittedCount = formatted.length - selected.length;
  if (omittedCount > 0) {
    const firstUser = entries.find(e => e.role === 'User');
    const anchor = firstUser
      ? `[Initial User Request]: ${truncateMiddle(firstUser.text, 300)}\n(... ${omittedCount} earlier turns omitted ...)`
      : `(... ${omittedCount} earlier turns omitted ...)`;
    selected.unshift(anchor);
  }

  const safeFrom = String(fromFamily || 'goose').replace(/[^a-z0-9_-]/gi, '');
  const safeTo = String(toEngineId || 'opencode-server').replace(/[^a-z0-9_-]/gi, '');
  const safeSid = String(sourceSessionId || '').replace(/["<>\r\n]/g, '');

  return [
    `<cross-engine-handoff from="${safeFrom}" to="${safeTo}" previous_session="${safeSid}">`,
    'Engine switched mid-conversation. Prior context below; continue without repeating earlier answers:',
    '',
    selected.join('\n\n'),
    '</cross-engine-handoff>'
  ].join('\n');
}

module.exports = {
  HANDOFF_BLOCK_RE,
  HIDDEN_PROMPT_BLOCKS_RE,
  stripCrossEngineHandoff,
  stripHiddenPromptBlocks,
  isCrossFamilySwitch,
  buildCrossEngineHandoffContext
};
