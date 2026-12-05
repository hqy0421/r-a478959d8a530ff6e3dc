import { departingDirection, endpoint, makeLayer } from "../catalog/pack.mjs";
import { distance, inMap, pointInside } from "../site/geometry.mjs";
import {
  floorById, floorTitleOf, packFloors, resolveLocationFloor, stopFloorId,
} from "../site/floor.mjs";
import { Journal } from "./journal.mjs";
import { resolveTrack, Transport } from "./media.mjs";

// 楼层判定辅助同时从走览模块转出，方便测试与外部定位接入按 Session 所在模块引用。
export {
  floorById, floorGroupsAt, floorTitleOf, judgeLocationReport, packFloors, resolveFloor,
  resolveLocationFloor, stopFloorId,
} from "../site/floor.mjs";

const arrivalRadius = 3;
const highAccuracy = 12;

export class Session {
  constructor(pack, { transport = new Transport(), makeId = () => crypto.randomUUID() } = {}) {
    this.pack = pack;
    this.transport = transport;
    this.makeId = makeId;
    this.layerId = pack.layers[0].id;
    // 已确认的所在楼层；null 表示定位报告尚未能判断楼层，此时不得开始任何讲解。
    this.floorId = null;
    this.language = pack.primary;
    this.journal = new Journal("");
    this.cursor = null;
  }

  floors() {
    return packFloors(this.pack);
  }

  floor(id = this.floorId) {
    return floorById(this.pack, id);
  }

  floorTitle(id = this.floorId) {
    return floorTitleOf(this.pack, id);
  }

  // 手动或由定位报告确认楼层。传 null/"" 表示回到“尚未判断”。
  setFloor(floorId) {
    if (floorId === null || floorId === undefined || floorId === "") {
      if (this.floorId === null) return;
      this.floorId = null;
      if (this.cursor) this.record("floor", { floorId: null, floorTitle: "未确认楼层" });
      return;
    }
    const floor = floorById(this.pack, floorId);
    if (!floor) throw new Error("找不到该楼层");
    if (this.floorId === floor.id) return;
    this.floorId = floor.id;
    if (this.cursor) this.record("floor", { floorId: floor.id, floorTitle: floor.title });
  }

  // 语义别名：确认游客当前所在楼层。
  confirmFloor(floorId) {
    this.setFloor(floorId);
    return this.floorId;
  }

  // 直接判定一份定位报告的楼层归属（不移动光标），供编排/外部定位接入使用。
  locateFloor(report = {}) {
    return resolveLocationFloor(this.pack, { x: report.x, y: report.y }, report);
  }

  resolveReport(report = {}) {
    return this.locateFloor(report);
  }

  // 命名别名：判定一份定位报告（含 x/y 与可选 floor/floorId）的楼层状态，不移动光标。
  resolveLocation(report = {}) {
    return this.locateFloor(report);
  }

  leg(id = this.cursor?.legId) {
    return this.pack.legs.find(item => item.id === id);
  }

  place(id) {
    return this.pack.places.find(item => item.id === id);
  }

  stop(id) {
    return this.pack.stops.find(item => item.id === id);
  }

  record(kind, details = {}) {
    return this.journal.append(kind, {
      exhibitId: this.pack.id, revision: this.pack.revision, layerId: this.layerId,
      floorId: this.floorId, language: this.language,
      legId: this.cursor?.legId, direction: this.cursor?.direction, ...details,
    });
  }

  start(entryId) {
    const entry = this.pack.entries.find(item => item.id === entryId);
    if (!entry) throw new Error("找不到入口");
    this.transport.clear();
    this.journal = new Journal(this.makeId());
    const { legId, direction } = entry;
    const start = this.place(endpoint(this.leg(legId), direction, false));
    this.cursor = { entryId, legId, direction, x: start.x, y: start.y, status: "walking" };
    // 入口本身属于某个楼层时，选择入口即确认所在层；旧的单层包默认唯一楼层。
    if (entry.floorId && floorById(this.pack, entry.floorId)) {
      this.floorId = entry.floorId;
    } else if (this.floors().length === 1) {
      this.floorId = this.floors()[0].id;
    } else {
      this.floorId = null;
    }
    this.record("start", { entryId });
    this.activateAt(this.cursor);
  }

  options() {
    if (this.cursor?.status !== "branch") return [];
    const branch = this.pack.branches.find(item => item.legId === this.cursor.legId && item.direction === this.cursor.direction);
    return (branch?.options ?? []).map(id => this.leg(id));
  }

  choose(legId) {
    const next = this.options().find(item => item.id === legId);
    if (!next) throw new Error("当前没有这条分岔路线");
    const previousLeg = this.cursor.legId;
    const junction = endpoint(this.leg(), this.cursor.direction);
    const point = this.place(junction);
    const direction = departingDirection(next, junction);
    Object.assign(this.cursor, { legId, direction, x: point.x, y: point.y, status: "walking" });
    this.record("choice", { previousLeg, junction });
    this.activateAt(this.cursor);
  }

  activateAt(point) {
    if (!this.cursor) return [];
    // 只考虑当前路段上、尚未认领的讲解点；路段归属继续承担岔口重叠地标的区分。
    const eligible = this.pack.stops.filter(stop =>
      stop.legId === this.cursor.legId && !this.journal.claimed(stop.legId, stop.id, stopFloorId(stop, this.pack)));
    let floorId = this.floorId;
    if (!floorId) {
      // 楼层尚未确认：若该坐标上下层都有围栏，不能开始任何一层的讲解。
      const decision = resolveLocationFloor(this.pack, point, { stops: eligible });
      if (decision.status === "ambiguous") return [];
      if (decision.status === "inferred") floorId = decision.floorId;
    }
    const cues = [];
    for (const stop of eligible) {
      if (!pointInside(point, stop)) continue;
      const stopFloor = stopFloorId(stop, this.pack);
      if (floorId && stopFloor !== floorId) continue;
      const track = resolveTrack(stop, this.language, this.pack.primary);
      const event = this.record("cue", {
        stopId: stop.id, title: stop.title, floorId: stopFloor,
        floorTitle: floorTitleOf(this.pack, stopFloor), trackLanguage: track.language,
        at: { x: point.x, y: point.y },
      });
      this.transport.load(stop.id, track);
      cues.push(event);
    }
    return cues;
  }

  move({ x, y, accuracy = 0, floor: floorHint, floorId: explicitFloorId } = {}, source = "keyboard") {
    if (!this.cursor || this.cursor.status !== "walking") return { accepted: false, reason: "先选择入口或分岔路线" };
    const point = { x, y };
    if (!inMap(point, this.pack.bounds)) return { accepted: false, reason: "定位超出地图" };
    if (!Number.isFinite(accuracy) || accuracy < 0 || accuracy > highAccuracy) return { accepted: false, reason: "定位精度不足" };

    const hint = explicitFloorId ?? floorHint;
    let floorStatus = this.floorId ? "confirmed" : "unknown";
    let ambiguity = null;

    if (hint !== undefined && hint !== null && hint !== "") {
      const decision = resolveLocationFloor(this.pack, point, { floorId: hint });
      if (decision.status === "invalid") {
        return { accepted: false, reason: decision.message, message: decision.message, floorStatus: "invalid" };
      }
      this.setFloor(decision.floorId);
      floorStatus = "confirmed";
    } else if (!this.floorId) {
      // 定位报告没有楼层，且当前也没有已确认楼层：按当前路段可激活点位判定。
      const eligible = this.pack.stops.filter(stop => stop.legId === this.cursor.legId);
      const decision = resolveLocationFloor(this.pack, point, { stops: eligible });
      if (decision.status === "ambiguous") {
        ambiguity = decision;
        floorStatus = "ambiguous";
      } else if (decision.status === "inferred") {
        this.floorId = decision.floorId;
        floorStatus = "inferred";
      }
    }

    Object.assign(this.cursor, point);
    const cues = ambiguity ? [] : this.activateAt(point);
    const exit = this.place(endpoint(this.leg(), this.cursor.direction));
    let arrived = false;
    if (distance(point, exit) <= arrivalRadius) {
      const branch = this.pack.branches.some(item => item.legId === this.cursor.legId && item.direction === this.cursor.direction);
      this.cursor.status = branch ? "branch" : "finished";
      this.record(branch ? "branch" : "finish", { placeId: exit.id, source });
      arrived = true;
    }
    return {
      accepted: true,
      floorStatus,
      floorId: this.floorId,
      floor: this.floorId,
      ambiguous: ambiguity !== null,
      reason: ambiguity?.message,
      message: ambiguity?.message ?? "",
      candidates: ambiguity?.groups.map(group => ({ floorId: group.floorId, floorTitle: group.floorTitle,
        stopIds: group.stops.map(stop => stop.id) })) ?? [],
      cues: cues.map(event => event.stopId),
      arrived,
    };
  }

  setLanguage(language) {
    if (!this.pack.languages.includes(language)) throw new Error("展览包不含该语言");
    if (language === this.language) return;
    this.language = language;
    const active = this.transport.current;
    if (active) this.transport.swap(resolveTrack(this.stop(active.stopId), language, this.pack.primary));
    if (this.cursor) this.record("language", { trackLanguage: this.transport.current?.track.language });
  }

  setLayer(layerId) {
    makeLayer(this.pack, layerId);
    if (this.layerId === layerId) return;
    this.layerId = layerId;
    if (this.cursor) this.record("map");
  }

  togglePlayback() {
    if (!this.transport.current) return;
    if (this.transport.current.started === null) this.transport.resume();
    else this.transport.pause();
  }

  tick() {
    const active = this.transport.current;
    if (!active || active.started === null || this.transport.position() < active.track.duration) return false;
    this.transport.pause();
    this.record("heard", { stopId: active.stopId, trackLanguage: active.track.language });
    return true;
  }

  snapshot() {
    return { revision: this.pack.revision, bounds: this.pack.bounds, language: this.language, layerId: this.layerId,
      floorId: this.floorId, cursor: this.cursor && { ...this.cursor }, runId: this.journal.runId,
      events: this.journal.events, media: this.transport.snapshot() };
  }

  restore(saved, { autoplay = false } = {}) {
    if (!saved || typeof saved !== "object") return;
    if (this.pack.languages.includes(saved.language)) this.language = saved.language;
    if (this.pack.layers.some(item => item.id === saved.layerId)) this.layerId = saved.layerId;
    // 楼层按快照原样恢复：快照没有已确认楼层时保持未判断，绝不能默认成另一层。
    if (saved.floorId && floorById(this.pack, saved.floorId)) {
      this.floorId = saved.floorId;
    } else if (this.floors().length === 1) {
      this.floorId = this.floors()[0].id;
    } else {
      this.floorId = null;
    }
    if (!Array.isArray(saved.events) || !saved.events.every(event => event?.exhibitId === this.pack.id) ||
        typeof saved.runId !== "string") return;
    this.journal = new Journal(saved.runId, saved.events);
    const current = saved.cursor;
    if (!current || !this.leg(current.legId) || ![1, -1].includes(current.direction) ||
        !["walking", "branch", "finished"].includes(current.status) || !inMap(current, this.pack.bounds)) return;
    this.cursor = { ...current };
    if (current.status === "branch" && this.options().length === 0) this.cursor.status = "finished";
    const cue = this.stop(saved.media?.stopId);
    if (cue && Number.isFinite(saved.media.offset) && saved.media.duration > 0) {
      // 旧快照可能没有楼层字段：用正在恢复的讲解点所属楼层补齐确认，避免把另一层当成当前层。
      const cueFloor = stopFloorId(cue, this.pack);
      if (!this.floorId && floorById(this.pack, cueFloor)) this.floorId = cueFloor;
      const track = resolveTrack(cue, this.language, this.pack.primary);
      const offset = saved.media.offset / saved.media.duration * track.duration;
      this.transport.load(cue.id, track, offset, autoplay && !saved.media.paused);
    }
  }

  replacePack(pack) {
    if (pack.id !== this.pack.id) throw new Error("需要为另一场馆打开独立走览");
    const saved = this.snapshot();
    this.transport.clear();
    this.pack = pack;
    this.cursor = null;
    if (!pack.languages.includes(this.language)) this.language = pack.primary;
    if (!pack.layers.some(layer => layer.id === this.layerId)) this.layerId = pack.layers[0].id;
    this.restore(saved, { autoplay: true });
    if (this.journal.runId) this.record("revision", { previousRevision: saved.revision });
  }
}
