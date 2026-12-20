"use strict";

// Keep callbacks out of setData. Every decision still passes the caller's
// account, version and page-lifetime checks before any business write.
function resolvePageDialog(page, confirmed) {
  const options = page && page._uiDialogOptions;
  if (!options) return;
  page._uiDialogOptions = null;
  page.setData({ uiDialog: null });
  if (typeof options.success === "function")
    options.success({ confirm: confirmed, cancel: !confirmed });
}

function showPageDialog(page, options) {
  if (!page || typeof page.setData !== "function" || page._uiDialogOptions) return false;
  page._uiDialogOptions = options;
  page.setData({
    uiDialog: {
      title: options.title || "请确认",
      content: options.content || "",
      showCancel: options.showCancel !== false,
      confirmText: options.confirmText || "确定",
      cancelText: options.cancelText || "取消",
      confirmButton: {
        content: options.confirmText || "确定",
        theme: options.confirmColor ? "danger" : "primary",
      },
    },
  });
  return true;
}

const dialogPageMethods = {
  confirmPageDialog() {
    resolvePageDialog(this, true);
  },
  cancelPageDialog() {
    resolvePageDialog(this, false);
  },
};

function showPageToast(page, options) {
  const toast =
    page && typeof page.selectComponent === "function" && page.selectComponent("#page-toast");
  if (toast && typeof toast.show === "function")
    toast.show({
      message: options.title,
      theme: options.icon === "success" ? "success" : "text",
      duration: options.duration || 2000,
    });
  else if (page && typeof page.setData === "function" && options.icon !== "success")
    page.setData({ errorMessage: options.title });
}

function isCurrentGroupJoinImageEvent(page, event) {
  const dataset = event?.currentTarget?.dataset;
  return (
    page._active &&
    page.data.groupJoinVisible &&
    Boolean(page.data.groupJoinImageUrl) &&
    dataset?.groupVersion === page._groupVersion &&
    dataset?.url === page.data.groupJoinImageUrl
  );
}

// Native scroll-view needs an explicit height. Fit short content and cap tall
// posters so the title and close actions stay outside the scrolling area.
// The group sheets fade without scaling so an early load still measures full width.
function measureGroupJoinBody(page, event) {
  const natural = event && event.detail;
  if (
    natural &&
    Number.isFinite(natural.width) &&
    natural.width > 0 &&
    Number.isFinite(natural.height) &&
    natural.height > 0
  )
    page._groupImageRatio = natural.height / natural.width;
  if (typeof wx === "undefined" || !wx.createSelectorQuery) return;
  const version = page._groupVersion;
  const measure = () => {
    if (!page._active || !page.data.groupJoinVisible || version !== page._groupVersion) return;
    const query = wx.createSelectorQuery();
    query.select(".group-join-body").boundingClientRect();
    query.select(".group-join-heading").boundingClientRect();
    query.select(".group-join-footer").boundingClientRect();
    query.select(".group-join-image").boundingClientRect();
    query.exec((rects) => {
      if (!page._active || !page.data.groupJoinVisible || version !== page._groupVersion) return;
      const [body, header, footer, image] = rects || [];
      if (!body || !header || !footer || !Number.isFinite(body.height)) return;
      const info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
      const available = Math.max(80, info.windowHeight - header.height - footer.height - 48);
      const imageHeight =
        image && image.width > 0 && page._groupImageRatio > 0
          ? Math.ceil(image.width * page._groupImageRatio)
          : 0;
      const contentHeight = imageHeight ? body.height - image.height + imageHeight : body.height;
      page.setData({
        ...(imageHeight ? { groupJoinImageHeight: imageHeight } : {}),
        groupJoinBodyHeight: Math.ceil(
          Math.min(contentHeight, available, info.windowHeight * 0.58),
        ),
      });
    });
  };
  if (wx.nextTick) wx.nextTick(measure);
  else measure();
}

module.exports = {
  isCurrentGroupJoinImageEvent,
  measureGroupJoinBody,
  showPageDialog,
  resolvePageDialog,
  dialogPageMethods,
  showPageToast,
};
