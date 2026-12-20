"use strict";

function readOwner(app) {
  try {
    if (!app || !app.weconqAuth || !app.weconqAuth.hasValidSession()) return null;
    const owner = app.getXiangwanAuthBinding
      ? app.getXiangwanAuthBinding()
      : {
          principalId: app.globalData && app.globalData.principalId,
          generation: app.weconqAuth.getSessionGeneration
            ? app.weconqAuth.getSessionGeneration()
            : 0,
        };
    if (!owner || !owner.principalId || !Number.isSafeInteger(owner.generation)) return null;
    return { principalId: String(owner.principalId).toLowerCase(), generation: owner.generation };
  } catch (_) {
    return null;
  }
}

function sameOwner(left, right) {
  return (
    !!left &&
    !!right &&
    left.principalId === right.principalId &&
    left.generation === right.generation
  );
}

function clearOwnedList(page, contentField = "items") {
  page._listOwner = null;
  page.setData({
    [contentField]: contentField === "items" ? [] : null,
    nextCursor: "",
    asOf: "",
    emptyMessage: "",
    loadMoreError: "",
    successMessage: "",
    removingSeriesId: "",
    loading: false,
    loadingMore: false,
  });
}

// Retained cards and cursors belong to an account AND its authentication
// generation. A failed refresh may retain only that same owner's data.
function beginOwnedListRead(page, app, contentField = "items") {
  const owner = readOwner(app);
  if (!owner) {
    clearOwnedList(page, contentField);
    page.setData({ needsLogin: true });
    return null;
  }
  const changed = !sameOwner(page._listOwner, owner);
  if (changed) clearOwnedList(page, contentField);
  page._listOwner = owner;
  page.setData({ needsLogin: false });
  return {
    changed,
    isCurrent() {
      const current = readOwner(app);
      if (sameOwner(current, owner)) return true;
      // A stale response must not clear a newer account's completed read.
      if (sameOwner(page._listOwner, owner)) {
        clearOwnedList(page, contentField);
        page.setData({
          needsLogin: !current,
          errorMessage: "登录状态已变化，请刷新后查看当前账号的数据",
        });
      }
      return false;
    },
  };
}

module.exports = { beginOwnedListRead, clearOwnedList, readOwner, sameOwner };
