import assert from "node:assert/strict";
import test from "node:test";
import {
  builtinPacks, coordinateGroups, parsePack, resolveLocationFloor, serializePack, validatePack,
} from "../src/catalog/pack.mjs";
import { DraftEditor } from "../src/catalog/editor.mjs";
import { Session } from "../src/walk/session.mjs";
import { exportJournal } from "../src/walk/journal.mjs";

const glassPack = () => structuredClone(builtinPacks.get("glasshouse"));
const makeSession = (pack = glassPack(), makeId = "floor-walk") =>
  new Session(pack, { makeId: typeof makeId === "function" ? makeId : () => makeId });
const cueRows = session => session.journal.select("cue").map(event => [event.floorId, event.legId, event.stopId]);

test("回声温室包含两层回廊，且多处讲解与首层共用平面坐标", () => {
  const pack = builtinPacks.get("glasshouse");
  assert.deepEqual(pack.floors.map(floor => floor.id), ["ground", "gallery"]);
  assert.match(pack.floors[1].title, /回廊/);
  assert.equal(validatePack(pack), pack);
  assert.deepEqual(parsePack(serializePack(pack)), pack);

  const shared = coordinateGroups(pack).filter(group => group.crossFloor);
  assert.ok(shared.length >= 2, "至少两组跨楼层共用坐标");
  const sharedKeys = shared.map(group => group.key).sort();
  assert.deepEqual(sharedKeys, ["34|31", "47|31", "58|31"]);
  for (const group of shared) {
    assert.deepEqual(group.floorIds.sort(), ["gallery", "ground"]);
    const ground = pack.stops.find(stop => stop.floorId === "ground" &&
      stop.center.x === group.x && stop.center.y === group.y);
    const gallery = pack.stops.find(stop => stop.floorId === "gallery" &&
      stop.center.x === group.x && stop.center.y === group.y);
    assert.ok(ground && gallery);
  }
});

test("已确认楼层时只开始该层讲解，换底图不换楼层，两层已听记录各自保留", () => {
  const session = makeSession();
  session.start("front");
  assert.equal(session.floorId, "ground");

  assert.deepEqual(session.move({ x: 34, y: 31, accuracy: 2 }, "gps").cues, ["waterline"]);
  assert.deepEqual(session.move({ x: 47, y: 31 }).cues, ["fern-bed"]);
  assert.deepEqual(session.move({ x: 58, y: 31 }).cues, ["echo-wall"]);
  assert.deepEqual(cueRows(session), [
    ["ground", "arrival", "waterline"],
    ["ground", "arrival", "fern-bed"],
    ["ground", "arrival", "echo-wall"],
  ]);

  // 切换底图（底图维度）不得改变楼层（楼层维度）。
  session.setLayer("survey");
  assert.equal(session.layerId, "survey");
  assert.equal(session.floorId, "ground");

  // 手动确认回廊层后，同一投影坐标只触发回廊讲解。
  session.setFloor("gallery");
  assert.equal(session.floorId, "gallery");
  assert.deepEqual(session.move({ x: 34, y: 31 }).cues, ["gallery-seed"]);
  assert.deepEqual(session.move({ x: 34, y: 31 }).cues, []); // 同层已听不重复
  assert.deepEqual(session.move({ x: 47, y: 31 }).cues, ["gallery-fern"]);
  assert.deepEqual(session.move({ x: 58, y: 31 }).cues, ["gallery-echo"]);

  assert.deepEqual(cueRows(session).map(row => row[2]),
    ["waterline", "fern-bed", "echo-wall", "gallery-seed", "gallery-fern", "gallery-echo"]);
  assert.equal(session.journal.select("cue").length, 6);
  assert.ok(session.journal.claimed("arrival", "waterline", "ground"));
  assert.ok(session.journal.claimed("arrival", "gallery-seed", "gallery"));
  assert.equal(session.journal.claimed("arrival", "waterline", "gallery"), false);

  const record = JSON.parse(exportJournal(session.pack, session.journal));
  assert.equal(record.events.filter(event => event.kind === "cue").every(event => event.floorId), true);
  assert.deepEqual(record.events.filter(e => e.kind === "map").map(e => e.layerId), ["survey"]);
  assert.deepEqual(record.events.filter(e => e.kind === "floor").map(e => [e.floorId, e.floorTitle]),
    [["gallery", "二层回廊"]]);
});

test("定位报告缺少楼层且上下层都可能时说明还不能判断且不开始讲解", () => {
  const pack = glassPack();
  pack.entries[0].floorId = undefined; // 首层入口不再自带楼层确认
  const session = makeSession(pack, "ambiguous-walk");
  session.start("front");
  assert.equal(session.floorId, null);

  const verdict = resolveLocationFloor(pack, { x: 34, y: 31 });
  assert.equal(verdict.status, "ambiguous");
  assert.match(verdict.message, /还不能判断/);
  assert.deepEqual(verdict.groups.map(group => group.floorId).sort(), ["gallery", "ground"]);
  assert.equal(resolveLocationFloor(pack, { x: 11, y: 31 }).status, "unknown");
  assert.equal(resolveLocationFloor(pack, { x: 34, y: 31 }, { floorId: "ground" }).status, "confirmed");
  assert.equal(resolveLocationFloor(pack, { x: 34, y: 31 }, { floorId: "basement" }).status, "invalid");
  assert.match(session.locateFloor({ x: 47, y: 31 }).message, /还不能判断/);

  const result = session.move({ x: 34, y: 31, accuracy: 2 }, "gps");
  assert.equal(result.accepted, true);
  assert.equal(result.ambiguous, true);
  assert.equal(result.floorStatus, "ambiguous");
  assert.match(result.reason, /还不能判断/);
  assert.deepEqual(result.candidates.map(candidate => candidate.floorId).sort(), ["gallery", "ground"]);
  assert.equal(session.floorId, null);
  assert.equal(session.journal.select("cue").length, 0);
  assert.deepEqual([session.cursor.x, session.cursor.y], [34, 31]); // 投影位置仍更新

  // 随后报告携带楼层，即可确认并只开始该层。
  const confirmed = session.move({ x: 34, y: 31, accuracy: 2, floor: "gallery" }, "gps");
  assert.equal(confirmed.ambiguous, false);
  assert.equal(session.floorId, "gallery");
  assert.deepEqual(cueRows(session), [["gallery", "arrival", "gallery-seed"]]);

  // 非法楼层报告按定位错误拒绝，且不移动光标。
  const bad = session.move({ x: 47, y: 31, floor: "basement" });
  assert.equal(bad.accepted, false);
  assert.match(bad.reason, /楼层/);
  assert.deepEqual([session.cursor.x, session.cursor.y], [34, 31]);
});

test("恢复走览保留已确认楼层，未判断状态也不会把另一层当成当前层", () => {
  const first = makeSession(glassPack(), "restore-gallery");
  first.start("gallery-front"); // 回廊入口确认二层，起点无围栏
  assert.equal(first.floorId, "gallery");
  const saved = first.snapshot();

  const restored = makeSession(glassPack(), "restore-gallery-2");
  restored.restore(saved);
  assert.equal(restored.floorId, "gallery");
  restored.move({ x: 34, y: 31 });
  assert.deepEqual(cueRows(restored), [["gallery", "arrival", "gallery-seed"]]);

  // 快照本身处于楼层未判断的歧义状态时，恢复后仍不得默认到首层。
  const ambiguousPack = glassPack();
  ambiguousPack.entries[0].floorId = undefined;
  const unsure = makeSession(ambiguousPack, "unsure");
  unsure.start("front");
  unsure.move({ x: 34, y: 31 });
  assert.equal(unsure.floorId, null);
  const unsureSaved = unsure.snapshot();

  const restoredUnsure = makeSession(glassPack(), "unsure-restored");
  restoredUnsure.restore(unsureSaved);
  assert.equal(restoredUnsure.floorId, null);
  const result = restoredUnsure.move({ x: 34, y: 31 });
  assert.equal(result.ambiguous, true);
  assert.equal(restoredUnsure.journal.select("cue").length, 0);
});

test("旧的单层展览包不携带 floors 时仍按原方式走览", () => {
  const pack = structuredClone(builtinPacks.get("tidal-pier"));
  assert.equal(pack.floors, undefined);
  const session = new Session(pack, { makeId: () => "legacy-walk" });
  session.start("reverse");
  assert.equal(session.floorId, "main");
  session.move({ x: 60, y: 34, accuracy: 2 }, "gps");
  assert.deepEqual(
    session.journal.select("cue").map(event => [event.legId, event.stopId]),
    [["anchor", "chain-rivet"]],
  );

  const saved = session.snapshot();
  const restored = new Session(structuredClone(builtinPacks.get("tidal-pier")), { makeId: () => "legacy-restore" });
  restored.restore(saved);
  assert.equal(restored.floorId, "main");
  restored.move({ x: 60, y: 34 });
  assert.equal(restored.journal.select("cue").length, 1);
});

test("编排草稿按坐标对照时能分辨每层可听点位", () => {
  const editor = new DraftEditor(glassPack());
  const comparison = editor.previewAt({ x: 34, y: 31 }, "zh-CN");
  assert.deepEqual(comparison.audible.map(row => [row.floorId, row.stopId]).sort(),
    [["gallery", "gallery-seed"], ["ground", "waterline"]]);
  assert.equal(comparison.floors.find(group => group.floorId === "ground").matches[0].id, "waterline");
  assert.equal(comparison.floors.find(group => group.floorId === "gallery").matches[0].id, "gallery-seed");

  const english = editor.previewAt({ x: 47, y: 31 }, "en");
  assert.equal(english.floors.find(group => group.floorId === "ground").matches[0].track.language, "en");
  assert.equal(english.floors.find(group => group.floorId === "gallery").matches[0].track.language, "en");

  const single = editor.preview("waterline", { x: 24, y: 32 }, "zh-CN");
  assert.equal(single.inside, false);
  assert.equal(single.floorId, "ground");
  assert.equal(editor.preview("waterline", { x: 34, y: 31 }, "zh-CN").inside, true);
});

test("上下两层点位可以成批对齐并通过发布校验", () => {
  const editor = new DraftEditor(glassPack());
  const aligned = editor.alignStops(["waterline", "gallery-seed"], { x: 40, y: 33 });
  assert.deepEqual(aligned.stops.map(stop => stop.center), [{ x: 40, y: 33 }, { x: 40, y: 33 }]);
  assert.equal(editor.draft.stops.find(stop => stop.id === "waterline").center.y, 33);

  const group = editor.coordinateGroups().find(item => item.key === "40|33");
  assert.equal(group.crossFloor, true);
  assert.deepEqual(group.floorIds.sort(), ["gallery", "ground"]);

  assert.throws(() => editor.alignStops([], { x: 1, y: 1 }), /选择/);
  assert.throws(() => editor.alignStops(["missing"], { x: 1, y: 1 }), /找不到/);
  assert.throws(() => editor.alignStops(["waterline"], { x: 999, y: 1 }), /范围/);

  editor.editStop("waterline", { x: 40, y: 33, radius: 7, language: "zh-CN", caption: "对齐后的种子架",
    duration: 13, floorId: "gallery" });
  assert.equal(editor.draft.stops.find(stop => stop.id === "waterline").floorId, "gallery");
  assert.throws(() => editor.editStop("waterline", { x: 40, y: 33, radius: 7, language: "zh-CN",
    caption: "x", duration: 13, floorId: "basement" }), /楼层/);

  const current = glassPack();
  editor.publish(current, next => {
    assert.equal(next.revision, 2);
    assert.equal(next.stops.find(stop => stop.id === "waterline").center.x, 40);
  });
});

test("展览包校验拒绝引用不存在楼层的讲解点或入口", () => {
  const badStop = glassPack();
  badStop.stops[0].floorId = "basement";
  assert.throws(() => validatePack(badStop), /楼层/);

  const badEntry = glassPack();
  badEntry.entries[0].floorId = "basement";
  assert.throws(() => validatePack(badEntry), /楼层/);

  const emptyFloors = glassPack();
  emptyFloors.floors = [];
  assert.throws(() => validatePack(emptyFloors), /楼层/);
});
