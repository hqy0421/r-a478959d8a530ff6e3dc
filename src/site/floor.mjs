import { pointInside } from "./geometry.mjs";

// 楼层（floor）与地图底图（layer）是两个互相独立的维度：
// 底图只决定投影样式，楼层决定同一平面坐标上哪一层的讲解可以开始。
// 旧展览包没有 floors 目录时，全部讲解点归入唯一的隐式单层。
export const LEGACY_FLOOR_ID = "main";

export function packFloors(pack) {
  if (pack && Array.isArray(pack.floors) && pack.floors.length > 0) return pack.floors;
  return [{ id: LEGACY_FLOOR_ID, title: "单层展览" }];
}

export function hasExplicitFloors(pack) {
  return !!(pack && Array.isArray(pack.floors) && pack.floors.length > 0);
}

export function floorById(pack, floorId) {
  if (floorId === undefined || floorId === null || floorId === "") return null;
  return packFloors(pack).find(floor => floor.id === floorId) ?? null;
}

export function stopFloorId(stop, pack) {
  return stop?.floorId || packFloors(pack)[0].id;
}

export function floorTitleOf(pack, floorId) {
  return floorById(pack, floorId)?.title ?? (floorId ? String(floorId) : "未确认楼层");
}

// 某个投影点落在哪些楼层的讲解围栏内；stops 可限定为当前路段可激活的讲解点。
export function floorGroupsAt(pack, point, { stops } = {}) {
  const candidates = stops ?? pack.stops ?? [];
  const groups = new Map();
  for (const stop of candidates) {
    if (!pointInside(point, stop)) continue;
    const floorId = stopFloorId(stop, pack);
    if (!groups.has(floorId)) {
      groups.set(floorId, { floorId, floorTitle: floorTitleOf(pack, floorId), stops: [] });
    }
    groups.get(floorId).stops.push(stop);
  }
  return [...groups.values()];
}

function ambiguityMessage(groups) {
  const names = groups.map(group => group.floorTitle).join("、");
  return `该投影位置同时落在${names}的讲解围栏内，定位报告缺少楼层，还不能判断游客所在楼层；请在定位报告中注明楼层后再开始讲解。`;
}

// 判定一份定位报告的楼层状态：
//  confirmed —— 报告明确携带有效楼层；
//  inferred  —— 报告未带楼层，但坐标只命中一个楼层，可由几何唯一确定；
//  ambiguous —— 报告未带楼层且上下层都可能，必须说明还不能判断，且不得开始任何讲解；
//  unknown   —— 坐标不落在任何围栏内；
//  invalid   —— 报告携带的楼层不在场馆楼层目录中。
export function resolveLocationFloor(pack, point, report = {}) {
  const requested = report.floorId ?? report.floor;
  const groups = floorGroupsAt(pack, point, { stops: report.stops });

  if (requested !== undefined && requested !== null && requested !== "") {
    const floor = floorById(pack, requested);
    if (!floor) {
      return {
        status: "invalid", ok: false, floorId: null, groups, candidates: groups, matches: [],
        message: `定位报告注明的楼层“${requested}”不在该场馆的楼层目录中。`,
      };
    }
    const group = groups.find(item => item.floorId === floor.id) ?? null;
    return {
      status: "confirmed", ok: true, floorId: floor.id, floor, groups,
      matches: group?.stops ?? [], message: "",
    };
  }

  if (groups.length >= 2) {
    return {
      status: "ambiguous", ok: false, floorId: null, groups, candidates: groups, matches: [],
      message: ambiguityMessage(groups),
    };
  }
  if (groups.length === 1) {
    return {
      status: "inferred", ok: true, floorId: groups[0].floorId, groups,
      matches: groups[0].stops, message: "",
    };
  }
  return { status: "unknown", ok: true, floorId: null, groups: [], candidates: [], matches: [], message: "" };
}

// 以完整定位报告（含 x/y，可选 floor/floorId）为输入的便捷入口。
export function judgeLocationReport(pack, report = {}) {
  return resolveLocationFloor(pack, { x: report.x, y: report.y }, report);
}

// 命名别名，便于不同调用习惯引用同一判定。
export const resolveFloor = resolveLocationFloor;
export const judgeFloorReport = judgeLocationReport;

// 按平面坐标把讲解点分组，标出跨楼层共用坐标的成组点位，供批量对齐使用。
export function coordinateGroups(pack) {
  const groups = new Map();
  for (const stop of pack.stops ?? []) {
    const key = `${stop.center.x}|${stop.center.y}`;
    if (!groups.has(key)) {
      groups.set(key, { key, x: stop.center.x, y: stop.center.y, members: [] });
    }
    groups.get(key).members.push({
      stopId: stop.id,
      title: stop.title,
      floorId: stopFloorId(stop, pack),
      floorTitle: floorTitleOf(pack, stopFloorId(stop, pack)),
    });
  }
  return [...groups.values()].map(group => {
    const floorIds = [...new Set(group.members.map(member => member.floorId))];
    return { ...group, floorIds, crossFloor: floorIds.length >= 2 };
  });
}

// 批量把若干讲解点的中心对齐到同一平面坐标（原地修改 stops 数组中的对象）。
export function alignStopBatch(stops, ids, center) {
  if (!Array.isArray(ids) || ids.length === 0) throw new Error("请选择需要批量对齐的讲解点");
  if (!center || !Number.isFinite(center.x) || !Number.isFinite(center.y)) {
    throw new Error("对齐坐标无效");
  }
  const byId = new Map(stops.map(stop => [stop.id, stop]));
  const updated = [];
  for (const id of ids) {
    const stop = byId.get(id);
    if (!stop) throw new Error("找不到待对齐的讲解点");
    stop.center = { x: center.x, y: center.y };
    updated.push(stop);
  }
  return updated;
}
