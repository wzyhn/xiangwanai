"use strict";

// Both public activity feeds accept at most 50 records per request.
const MAX_FEED_LIMIT = 50;

async function readActivityPage(read, filter, collection, retainedCount, isCurrent) {
  if (retainedCount <= filter.limit) return read(filter);

  let result;
  let cursor = "";
  const seenCursors = new Set();
  for (let remaining = retainedCount; remaining > 0; ) {
    const limit = Math.min(MAX_FEED_LIMIT, remaining);
    const page = await read({ ...filter, cursor, limit });
    if (!isCurrent()) return null;
    if (!result) result = { ...page, [collection]: [] };
    result[collection].push(...page[collection]);
    result.next_cursor = page.next_cursor;
    remaining -= limit;
    cursor = String(page.next_cursor || "").trim();
    if (!cursor) break;
    if (seenCursors.has(cursor) || !page[collection].length) {
      throw new Error("活动列表更新中断，请重试");
    }
    seenCursors.add(cursor);
  }
  return result;
}

module.exports = { readActivityPage };
