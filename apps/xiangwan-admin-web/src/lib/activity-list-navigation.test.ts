import assert from "node:assert/strict";
import test from "node:test";
import {
  activityEditorHref,
  activityListHref,
  activityListReturnHref,
  activityListState,
  pastListState,
  pastListHref,
} from "./activity-list-navigation.ts";

const seriesId = "55555555-5555-4555-8555-555555555555";
test("editor modes preserve their query when carrying a filtered return destination", () => {
  const back = activityListHref({ seriesId, page: 2, status: "draft" });
  const url = new URL(activityEditorHref("/activities/example?mode=manage&intent=publish", back), "https://admin.invalid");
  assert.equal(url.searchParams.get("mode"), "manage");
  assert.equal(url.searchParams.get("intent"), "publish");
  assert.equal(url.searchParams.get("return_to"), back);
});
test("activity list state round-trips through an editor without carrying extra data", () => {
  const href = activityListHref({ seriesId, page: 3 });
  const target = new URL(activityEditorHref("/activities/example", href), "https://admin.invalid");
  assert.equal(activityListReturnHref(target.searchParams.get("return_to")), href);
  assert.deepEqual(activityListState(new URL(href, target).searchParams), { seriesId, page: 3 });
  assert.equal(activityListReturnHref(href + "&search=private&phone=123"), href);
});
test("activity return navigation refuses external destinations and malformed filters", () => {
  for (const value of [
    null,
    "https://evil.invalid/activities",
    "//evil.invalid/activities",
    "/activities/new",
    "/registrations",
    "/activities#fragment",
    "/activities/../orders",
    "/activities?" + "x".repeat(301),
  ])
    assert.equal(activityListReturnHref(value), "/activities");
  for (const page of ["0", "-1", "1e3", "1.5", "9999999", "bad"])
    assert.deepEqual(activityListState(new URLSearchParams({ series_id: "bad", page })), {
      seriesId: "",
      page: 1,
    });
});

test("activity and past list filters survive editing with separate lifecycle and material states", () => {
  const state = {
    seriesId,
    page: 4,
    query: "AI 圆桌",
    status: "completed",
    activityType: "course",
  };
  const activities = activityListHref(state);
  assert.deepEqual(
    activityListState(new URL(activities, "https://admin.invalid").searchParams),
    state,
  );
  const past = pastListHref({ ...state, review: "unpublished_changes" });
  const expected = {
    seriesId,
    page: 4,
    query: "AI 圆桌",
    activityType: "course",
    review: "unpublished_changes",
  };
  assert.deepEqual(pastListState(new URL(past, "https://admin.invalid").searchParams), expected);
  assert.equal(
    activityListReturnHref(past + "&phone=private&status=published&token=private"),
    past,
  );
  const editor = new URL(
    activityEditorHref("/past-activities/example/resources", past),
    "https://admin.invalid",
  );
  assert.equal(activityListReturnHref(editor.searchParams.get("return_to")), past);
});
test("list filters reject control characters and invalid states and limit search length", () => {
  assert.deepEqual(
    activityListState(
      new URLSearchParams({ q: "bad\nquery", status: "invalid", activity_type: "invalid" }),
    ),
    { seriesId: "", page: 1 },
  );
  assert.equal(activityListState(new URLSearchParams({ q: "x".repeat(100) })).query?.length, 60);
  assert.equal(activityListReturnHref("/past-activities?" + "x".repeat(1200)), "/activities");
});
