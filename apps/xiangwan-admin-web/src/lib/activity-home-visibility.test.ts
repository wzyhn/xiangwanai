import assert from "node:assert/strict";
import test from "node:test";
import { activityHomeVisibility } from "./activity-home-visibility.ts";
import type { Instance, Series } from "./types.ts";

const instance = {id:"current",status:"published"} as Instance;
const series = {status:"active",home_visible:true,current_instance_id:"current"} as Series;
test("publication alone never claims homepage exposure", () => {
  assert.match(activityHomeVisibility(instance,{...series,home_visible:false}),/关闭/);
  assert.match(activityHomeVisibility(instance,{...series,current_instance_id:"newer"}),/其他期次/);
  assert.match(activityHomeVisibility({...instance,status:"draft"},series),/尚未发布/);
  assert.match(activityHomeVisibility(instance,{...series,status:"archived"}),/归档/);
  assert.equal(activityHomeVisibility(instance,series),"已进入首页展示范围");
  assert.match(activityHomeVisibility(instance),/待读取/);
});
