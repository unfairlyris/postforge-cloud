// Shared cross-engine anti-replay: cancelled historical posts also block automatic drafts.
export const noPostHistory="NOT EXISTS(SELECT 1 FROM posts WHERE media_id=? AND platform=?)";
export const postHistoryQuery="SELECT id FROM posts WHERE media_id=? AND platform=? LIMIT 1";
