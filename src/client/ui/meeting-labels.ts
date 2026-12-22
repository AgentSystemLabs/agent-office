import * as core from '../../shared/meetings';
import { fmtCost, fmtTokens, type Meeting, type MeetingPattern, type MeetingRecord, type MeetingSeat } from '../../shared/protocol';
import { zh } from './language';
import { notice } from './notices';

export { MEETING_PATTERN_IDS, slugify } from '../../shared/meetings';

// Presentation only. Keep the server's internal roles, notes and prompt templates as authored.
const tw: Record<MeetingPattern, Pick<core.PatternDef,'label'|'roles'|'blurb'|'roundsNote'|'stages'>> = {
  debate: {
    label: '辯論', roles: ['主席','實務代表','質疑者','精簡方案代表','使用者代表'],
    blurb: '每位員工先提案，再互相評論。最後一輪由主席整理決議。',
    roundsNote: '第一輪提案，最後一輪作成決議，中間各輪用於互評。',
  },
  lead: {
    label: '組長與團隊', roles: ['組長','工程師','工程師','工程師','工程師'],
    blurb: '組長分配工作，成員各自完成一部分，再由組長整合成果並撰寫報告。',
    stages: ['規劃','執行','整合'],
  },
  mapreduce: {
    label: '分工與彙整', roles: ['彙整者','執行者','執行者','執行者','執行者'],
    blurb: '將檔案、模組或議題分給不同員工處理，再由主持人彙整結果。',
    stages: ['分別處理','彙整結果'],
  },
  redblue: {
    label: '紅藍雙方檢查', roles: ['藍隊','紅隊'],
    blurb: '紅隊逐輪找出變更中的錯誤與安全問題，藍隊核對、修正並撰寫報告。',
    roundsNote: '每輪各檢查和修正一次。紅隊未發現新問題時會提早結束。',
  },
  review: {
    label: '聯合審查', roles: ['正確性','安全性','效能與簡潔性','測試','API 設計'],
    blurb: '成員從不同角度審查合併請求。主持人將意見合併後張貼至該合併請求。',
    stages: ['分別審查','彙整審查意見'],
  },
};
export const MEETING_PATTERNS = Object.fromEntries(core.MEETING_PATTERN_IDS.map(id => {
  const raw = core.MEETING_PATTERNS[id];
  return [id, zh() ? {...raw,...tw[id]} : raw];
})) as Record<MeetingPattern,core.PatternDef>;

export function roleLabel(pattern: MeetingPattern, seat: MeetingSeat | undefined, index: number) {
  if (!seat) return '?';
  if (!zh() || !seat.defaultRole) return seat.role;
  const raw = core.MEETING_PATTERNS[pattern].roles[index];
  const label = tw[pattern].roles[index];
  const suffix = raw && seat.role.startsWith(raw) ? seat.role.slice(raw.length) : undefined;
  return label && suffix !== undefined && /^(?: \d+)?$/.test(suffix) ? label + suffix : seat.role;
}
export function doing(label: string) {
  if (!zh()) return label;
  const words: Record<string,string> = {
    proposing:'正在提案', critiquing:'正在互評', planning:'正在規劃', mapping:'正在分別處理', reducing:'正在彙整',
    attacking:'正在檢查問題', fixing:'正在修正', reviewing:'正在審查',
  };
  return Object.hasOwn(words,label) ? words[label] : notice(label);
}
export function outputProblem(file: string) {
  const error=core.outputProblem(file);
  if (!error || !zh()) return error;
  const errors: Record<string,string> = {
    'Say which file the meeting writes':'請指定會議的輸出檔案。',
    'That output path is too long':'檔案路徑過長，最多 200 個字元。',
    'The output file goes inside the project: give a path relative to it':'請使用專案內的相對路徑。',
    'The output path can’t have empty, . or .. parts':'路徑不能有空白段落、. 或 ..。',
    'The output path has control characters in it':'路徑不能包含控制字元。',
  };
  return errors[error] ?? error.replace(/^The output can’t go in /, '輸出檔案不能放在 ');
}
export function fixedRounds(p: core.PatternDef) {
  const fixed=core.fixedRounds(p);
  if (!fixed || !zh()) return fixed;
  const line=p.label+'固定進行 '+p.rounds.max+' 輪';
  return {line, stages:fixed.stages, why:line+'。每輪代表一個步驟，無法增減。'};
}
export function meetingSpend(m: Pick<Meeting,'tokens'|'cost'|'costKnown'>) {
  if (!zh()) return core.meetingSpend(m);
  const amount=m.costKnown ? ' · '+fmtCost(m.cost) : m.cost>0 ? ' · '+fmtCost(m.cost)+' 以上' : '';
  return fmtTokens(m.tokens)+' 個詞元'+amount;
}
export function meetingStage(m: Meeting) {
  if (!zh()) return core.meetingStage(m);
  const actions=[...new Set(m.turns.filter(t=>t.state!=='done').map(t=>doing(t.doing)))].join('、');
  return '第 '+m.round+' 輪，共 '+m.rounds+' 輪'+(actions?' · '+actions:'');
}
export function meetingSummary(m: Meeting) {
  if (!zh()) return core.meetingSummary(m);
  const p=MEETING_PATTERNS[m.pattern];
  const line=[p.icon+' '+p.label, m.status==='done'? '共 '+m.round+' 輪' : meetingStage(m), meetingSpend(m)];
  if (m.status==='stopped') line.push('⛔ '+(m.reason? notice(m.reason) : '已停止'));
  if (m.status==='done') {
    line.push('✅ '+m.output);
    if (m.review?.url) line.push('已張貼至合併請求');
    else if (m.review?.error) line.push('無法張貼。'+notice(m.review.error));
    else if (m.worktree) line.push((m.commit?'已提交至分支 ':'獨立工作目錄 ')+m.worktree.branch);
  }
  return line.join(' · ');
}
export function meetingRecord(r: MeetingRecord) {
  if (!zh() || !Object.hasOwn(MEETING_PATTERNS,r.pattern)) return r.summary;
  const {icon,label}=MEETING_PATTERNS[r.pattern];
  const parts=[icon+' '+label,r.status==='done'?'已完成':r.status==='stopped'?'已停止':'進行中'];
  const n=/ · (?:in )?(?:round (\d+) of (\d+)|(\d+) rounds?) · ([^·]+?) tokens(?: · (\$[\d,.]+\+?))?/.exec(r.summary);
  if (n) {
    parts.push(n[3]?'共 '+n[3]+' 輪':'第 '+n[1]+' 輪，共 '+n[2]+' 輪',n[4]+' 個詞元');
    if (n[5]) parts.push(n[5]);
  }
  if (r.status==='done') parts.push(r.output);
  else if (r.summary.includes('⛔ ')) parts.push(notice(r.summary.split('⛔ ').slice(1).join('⛔ ')));
  if (r.branch) parts.push(r.branch);
  return parts.join(' · ');
}
