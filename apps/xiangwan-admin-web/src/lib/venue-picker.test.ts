import assert from "node:assert/strict";
import test from "node:test";
import { mapPickerUrl, parseTencentVenue, parseVenueCoordinates, savedVenues } from "./venue-picker.ts";
import type { Session } from "./types.ts";

test("coordinates require two complete numbers, retaining legitimate zero", () => {
  assert.deepEqual(parseVenueCoordinates("117.20， 39.08"), { longitude: "117.2", latitude: "39.08" });
  assert.deepEqual(parseVenueCoordinates("经度：117.2 纬度：39.08"), { longitude: "117.2", latitude: "39.08" });
  assert.deepEqual(parseVenueCoordinates("0, 0"), { longitude: "0", latitude: "0" });
  for (const value of ["", "117.2,", ",39.08", "117,,39", "117,39,0", "Infinity,1", "181,39", "117,91", "0x10,39"])
    assert.equal(parseVenueCoordinates(value), null, value);
});

const location = { module: "locationPicker", latlng: { lng: 117.2, lat: 39.08 }, poiname: "测试场地", poiaddress: "天津市和平区测试街1号" };

test("Tencent's selected point fills coordinates, name, address and matching district", () => {
  assert.deepEqual(parseTencentVenue(location), { venueName: "测试场地", address: "天津市和平区测试街1号", longitude: "117.2", latitude: "39.08", area: "heping" });
  assert.equal(parseTencentVenue({ ...location, poiaddress: "天津市滨海新区测试街1号" })?.area, "binhai");
});

test("malformed provider messages never become form data", () => {
  for (const data of [null, "message", {}, { ...location, module: "anotherWidget" }, { ...location, latlng: { lng: "117", lat: 39 } },
    { ...location, latlng: { lng: 181, lat: 39 } }, { ...location, poiname: "" }, { ...location, poiname: "x\nname" },
    { ...location, poiaddress: "" }, { ...location, poiname: "x".repeat(201) }]) assert.equal(parseTencentVenue(data), null);
});

test("an unrecognised address does not invent a district", () => {
  assert.equal(parseTencentVenue({ ...location, poiaddress: "北京市测试街1号" })?.area, undefined);
});

test("saved places deduplicate only the same complete offline location", () => {
  const place = { delivery_mode: "offline", venue_name: "场地", address: "天津地址", longitude: 117.2, latitude: 39.08, area: "heping" } as Session;
  assert.equal(savedVenues([place, { ...place }, { ...place, longitude: 117.3 }]).length, 2);
  assert.equal(savedVenues([{ ...place, longitude: undefined }, { ...place, latitude: null } as unknown as Session,
    { ...place, venue_name: "" }, { ...place, delivery_mode: "online" }]).length, 0);
});

test("the map uses latitude-longitude order without setting default form values", () => {
  const url = new URL(mapPickerUrl("example-map-component-key", "117.2", "39.08"));
  assert.equal(url.origin, "https://apis.map.qq.com");
  assert.equal(url.searchParams.get("coord"), "39.08,117.2");
  assert.equal(url.searchParams.get("type"), "1");
  assert.equal(url.searchParams.get("coordtype"), "5");
  assert.equal(new URL(mapPickerUrl("example-map-component-key", "", "")).searchParams.get("coord"), "39.085,117.2");
});
