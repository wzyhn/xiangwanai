const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type ListState = {
  seriesId: string;
  page: number;
  query?: string;
  status?: string;
  activityType?: string;
  review?: string;
};
const statuses = ["draft", "pending_publish", "published", "completed", "cancelled", "archived"];
const reviews = ["not_started", "draft", "published", "unpublished_changes", "unknown"];

export function activityListState(params: Pick<URLSearchParams, "get">) {
  const series = params.get("series_id") || "";
  const value = params.get("page") || "1";
  const page = /^\d{1,6}$/.test(value) && Number(value) >= 1 ? Number(value) : 1;
  const state: ListState = { seriesId: uuid.test(series) ? series : "", page };
  const query = (params.get("q") || "").trim().slice(0, 60);
  const status = params.get("status") || "";
  const type = params.get("activity_type") || "";
  if (query && !/[\u0000-\u001f\u007f]/.test(query)) state.query = query;
  if (statuses.includes(status)) state.status = status;
  if (/^(ai_roundtable|special_event|course|competition|custom|[a-f0-9]{32})$/.test(type))
    state.activityType = type;
  return state;
}

export function activityListHref(state: ListState) {
  const params = new URLSearchParams();
  const valid = activityListState(
    new URLSearchParams({
      series_id: state.seriesId,
      page: String(state.page),
      q: state.query || "",
      status: state.status || "",
      activity_type: state.activityType || "",
    }),
  );
  if (valid.seriesId) params.set("series_id", valid.seriesId);
  if (valid.page > 1) params.set("page", String(valid.page));
  if (valid.query) params.set("q", valid.query);
  if (valid.status) params.set("status", valid.status);
  if (valid.activityType) params.set("activity_type", valid.activityType);
  return `/activities${params.size ? `?${params}` : ""}`;
}

export function pastListState(params: Pick<URLSearchParams, "get">): ListState {
  const state = activityListState(params);
  delete state.status;
  const review = params.get("review") || "";
  if (reviews.includes(review)) state.review = review;
  return state;
}
export function pastListHref(state: ListState) {
  const url = new URL(activityListHref({ ...state, status: undefined }), "https://admin.invalid");
  if (state.review && reviews.includes(state.review)) url.searchParams.set("review", state.review);
  return `/past-activities${url.search}`;
}

// Only canonical activity/past list filters travel through editor links.
// Contact search, credentials, arbitrary destinations and query keys are dropped.
export function activityListReturnHref(value: string | null) {
  if (!value || value.length > 1200) return "/activities";
  try {
    const url = new URL(value, "https://admin.invalid");
    if (
      !value.startsWith("/") ||
      url.origin !== "https://admin.invalid" ||
      !["/activities", "/past-activities"].includes(url.pathname) ||
      url.hash
    )
      return "/activities";
    return url.pathname === "/past-activities"
      ? pastListHref(pastListState(url.searchParams))
      : activityListHref(activityListState(url.searchParams));
  } catch {
    return "/activities";
  }
}

export function activityEditorHref(path: string, listHref: string) {
  const back = activityListReturnHref(listHref);
  return back === "/activities" ? path : `${path}${path.includes("?") ? "&" : "?"}return_to=${encodeURIComponent(back)}`;
}
