"use strict";

const defaults = Object.freeze({
  ai_roundtable: "AI圆桌派",
  special_event: "专题活动",
  course: "课程",
  competition: "赛事",
  custom: "自定义活动",
});
let names = {};
function isActivityTypeCode(value) {
  return (
    typeof value === "string" &&
    (Object.prototype.hasOwnProperty.call(defaults, value) || /^[0-9a-f]{32}$/.test(value))
  );
}
function setActivityTypeCatalogue(items) {
  names = Object.fromEntries(items.map((item) => [item.code, item.name]));
}
function managedActivityTypeName(code) {
  return names[code] || "";
}
function activityColourTone(code) {
  const known = {
    ai_roundtable: "yellow",
    special_event: "pink",
    course: "blue",
    competition: "green",
    custom: "orange",
  };
  if (Object.prototype.hasOwnProperty.call(known, code)) return known[code];
  const colours = ["yellow", "pink", "blue", "green", "orange", "cyan"];
  let hash = 0;
  for (const character of String(code || "")) hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
  return colours[hash % colours.length];
}
module.exports = {
  isActivityTypeCode,
  setActivityTypeCatalogue,
  managedActivityTypeName,
  activityColourTone,
};
