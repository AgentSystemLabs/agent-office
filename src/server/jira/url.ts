export interface ParsedJiraUrl {
  origin: string;
  boardId?: number;
  projectKey?: string;
}

export function parseJiraBoardUrl(rawUrl: string): ParsedJiraUrl | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  const origin = parsed.origin;
  const pathname = parsed.pathname;
  let boardId: number | undefined;
  let projectKey: string | undefined;

  // 1. Check query params e.g. ?rapidView=42 or ?projectKey=PROJ
  const rapidView = parsed.searchParams.get('rapidView') || parsed.searchParams.get('boardId');
  if (rapidView && /^\d+$/.test(rapidView)) {
    boardId = parseInt(rapidView, 10);
  }
  const qProj = parsed.searchParams.get('projectKey') || parsed.searchParams.get('project');
  if (qProj) {
    projectKey = qProj.toUpperCase();
  }

  // 2. Path: /jira/software-projects/<KEY>/boards/<BOARD_ID>
  const swBoardsMatch = /\/software-projects\/([A-Za-z0-9_-]+)\/boards\/(\d+)/i.exec(pathname);
  if (swBoardsMatch) {
    if (!projectKey) projectKey = swBoardsMatch[1].toUpperCase();
    if (!boardId) boardId = parseInt(swBoardsMatch[2], 10);
  }

  // 3. Path: /projects/<KEY>/boards/<BOARD_ID>
  const projBoardsMatch = /\/projects\/([A-Za-z0-9_-]+)\/boards\/(\d+)/i.exec(pathname);
  if (projBoardsMatch) {
    if (!projectKey) projectKey = projBoardsMatch[1].toUpperCase();
    if (!boardId) boardId = parseInt(projBoardsMatch[2], 10);
  }

  // 4. Path: /boards/<BOARD_ID>
  const boardsMatch = /\/boards\/(\d+)/i.exec(pathname);
  if (boardsMatch && !boardId) {
    boardId = parseInt(boardsMatch[1], 10);
  }

  // 5. Path: /browse/<KEY>-<NUM>
  const browseMatch = /\/browse\/([A-Za-z0-9]+)-\d+/i.exec(pathname);
  if (browseMatch && !projectKey) {
    projectKey = browseMatch[1].toUpperCase();
  }

  return {
    origin,
    boardId,
    projectKey,
  };
}
