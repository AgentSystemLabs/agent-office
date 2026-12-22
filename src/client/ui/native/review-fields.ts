import type { ReviewRequest } from '../../../shared/codex-office';
import { bi } from './api';

interface NativeFields {
  kind?: unknown;
  command?: unknown;
  cwd?: unknown;
  reason?: unknown;
  grantRoot?: unknown;
  networkApprovalContext?: { protocol?: unknown; host?: unknown };
  permissions?: Requested;
  additionalPermissions?: Requested;
}
interface Requested {
  network?: { enabled?: unknown };
  fileSystem?: { read?: unknown; write?: unknown; entries?: unknown };
}

/** Extra labels for the original text that has passed server-side display checks. Never
 * send a command to a translator, guess whether it is safe or substitute a summary for it. */
export function reviewFields(req: ReviewRequest): [string,string][] {
  if (!req.original || req.kind === 'other' || req.kind === 'input') return [];
  const rows: [string,string][] = [];
  const add = (label: string, value: unknown) => {
    if (typeof value === 'string' && value && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\p{Cf}]/u.test(value))
      rows.push([label,value]);
  };
  const list = (label:string,values:unknown) => {
    if (Array.isArray(values)) for (const value of values) add(label,value);
  };
  try {
    const p: NativeFields = JSON.parse(req.original).params;
    if (req.kind === 'command') {
      const label = p.kind === 'writeStdin' ? bi('送往終端機的輸入', 'Input to terminal') :
        p.kind === 'humanCommand' ? bi('須親自審核的命令', 'Human approval required') : bi('即將執行的命令', 'Command');
      add(label,p.command);
    }
    add(bi('工作目錄', 'Working folder'),p.cwd);
    add(bi('要求原因（原文）', 'Reason as supplied'),p.reason);
    add(bi('網路目的地','Network destination'),p.networkApprovalContext?.host);
    add(bi('通訊協定','Protocol'),p.networkApprovalContext?.protocol);
    add(bi('額外授權目錄','Additional grant root'),p.grantRoot);
    for(const grant of [p.permissions,p.additionalPermissions]) {
      if (grant?.network?.enabled === true) add(bi('額外網路權限','Network access'),bi('請求啟用','Requested'));
      const fs=grant?.fileSystem;
      const read=bi('請求讀取','Read access'), write=bi('請求寫入','Write access');
      list(read,fs?.read);
      list(write,fs?.write);
      if (Array.isArray(fs?.entries)) for(const item of fs.entries) {
        const label=item?.access==='write'?write:item?.access==='read'?read:item?.access==='deny'?bi('限制存取','Denied access'):bi('其他權限','Other permissions');
        const target=item?.path;
        add(label,target?.type==='path'?target.path:JSON.stringify(target));
      }
    }
    if (req.changes) {
      const changes=JSON.parse(req.changes);
      if (Array.isArray(changes)) for (const c of changes) add(bi('變更檔案','File to change'),c?.path);
    }
  } catch { return []; }
  // An unbounded overlay would make the original harder to review. Show the original alone.
  return rows.length <= 20 && rows.every(([,v])=>v.length<=3000) ? rows : [];
}
