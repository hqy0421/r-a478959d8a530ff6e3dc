import { departingDirection, endpoint, serializePack, validatePack } from "./pack.mjs";
import { distance, inMap, pointInside } from "../site/geometry.mjs";
import {
  alignStopBatch, coordinateGroups as coordinateGroupsOf, floorTitleOf, packFloors, stopFloorId,
} from "../site/floor.mjs";
import { resolveTrack } from "../walk/media.mjs";

export class DraftEditor {
  constructor(pack) {
    this.draft = structuredClone(pack);
  }

  floorChoices() {
    return packFloors(this.draft).map(floor => ({ id: floor.id, title: floor.title }));
  }

  editStop(id, changes) {
    const stop = this.draft.stops.find(item => item.id === id);
    if (!stop) throw new Error("找不到待编排的讲解点");
    const { x, y, radius, language, caption, duration, floorId } = changes;
    const center = { x, y };
    if (!inMap(center, this.draft.bounds) || !Number.isFinite(radius) || radius < 1 || radius > 30 ||
        !this.draft.languages.includes(language) || !caption.trim() || caption.length > 500 ||
        !Number.isFinite(duration) || duration < 1 || duration > 240) {
      throw new Error("请检查坐标、半径、稿件和媒体时长");
    }
    if (floorId !== undefined && floorId !== null && floorId !== "") {
      if (!this.draft.floors?.some(floor => floor.id === floorId)) throw new Error("请选择有效的楼层");
      stop.floorId = floorId;
    }
    stop.center = center;
    stop.radius = radius;
    const fallback = resolveTrack(stop, language, this.draft.primary);
    stop.tracks[language] = { caption, duration, tone: fallback.tone };
    return stop;
  }

  branchChoices(legId, direction) {
    const leg = this.draft.legs.find(item => item.id === legId);
    if (!leg || ![1, -1].includes(direction)) throw new Error("请选择岔口来路");
    const junction = endpoint(leg, direction);
    return this.draft.legs.filter(item => item.id !== legId && [item.from, item.to].includes(junction));
  }

  editBranch(legId, direction, options) {
    const valid = new Set(this.branchChoices(legId, direction).map(leg => leg.id));
    if (new Set(options).size !== options.length || options.some(id => !valid.has(id))) {
      throw new Error("岔口目标需连接来路的终点");
    }
    const others = this.draft.branches.filter(item => item.legId !== legId || item.direction !== direction);
    this.draft.branches = options.length ? [...others, {legId, direction, options: [...options]}] : others;
    return options.map(id => departingDirection(this.draft.legs.find(item => item.id === id),
      endpoint(this.draft.legs.find(item => item.id === legId), direction)));
  }

  preview(id, point, language) {
    const stop = this.draft.stops.find(item => item.id === id);
    if (!stop) throw new Error("找不到待预览的讲解点");
    const floorId = stopFloorId(stop, this.draft);
    return {
      inside: pointInside(point, stop),
      track: resolveTrack(stop, language, this.draft.primary),
      floorId,
      floorTitle: floorTitleOf(this.draft, floorId),
    };
  }

  // 用一个投影坐标对照整份草稿：按楼层分组，标明每层哪个讲解点在围栏内（即可听）。
  previewAt(point, language = this.draft.primary) {
    if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) throw new Error("对照坐标无效");
    const floors = packFloors(this.draft).map(floor => {
      const rows = this.draft.stops
        .filter(stop => stopFloorId(stop, this.draft) === floor.id)
        .map(stop => {
          const gap = distance(point, stop.center) - stop.radius;
          return {
            id: stop.id,
            title: stop.title,
            floorId: floor.id,
            floorTitle: floor.title,
            center: { ...stop.center },
            radius: stop.radius,
            inside: pointInside(point, stop),
            clearance: gap,
            track: resolveTrack(stop, language, this.draft.primary),
          };
        });
      const matches = rows.filter(row => row.inside);
      return { floorId: floor.id, floorTitle: floor.title, inside: matches.length > 0, matches, rows };
    });
    const audible = floors.flatMap(group => group.matches.map(row => ({
      floorId: group.floorId, floorTitle: group.floorTitle, stopId: row.id, title: row.title,
    })));
    return { point: { x: point.x, y: point.y }, language, floors, audible };
  }

  // 上下两层点位经常成批对齐：把勾选的多个讲解点一次性移到同一平面坐标。
  alignStops(ids, centerOrX, maybeY) {
    const center = typeof centerOrX === "number" ? { x: centerOrX, y: maybeY } : centerOrX;
    if (!center || !Number.isFinite(center.x) || !Number.isFinite(center.y) ||
        !inMap(center, this.draft.bounds)) {
      throw new Error("对齐坐标超出地图范围");
    }
    const updated = alignStopBatch(this.draft.stops, ids, center);
    return {
      center: { ...center },
      stops: updated.map(stop => ({
        id: stop.id,
        title: stop.title,
        floorId: stopFloorId(stop, this.draft),
        center: { ...stop.center },
      })),
    };
  }

  // 草稿中按共用坐标聚成的点位组（含跨楼层组），供编排器挑选成批对齐对象。
  coordinateGroups() {
    return coordinateGroupsOf(this.draft);
  }

  publish(current, apply) {
    if (current.id !== this.draft.id || current.revision !== this.draft.revision) {
      throw new Error("现场版已变化，请重新打开草稿");
    }
    const next = { ...structuredClone(this.draft), revision: current.revision + 1 };
    validatePack(next);
    apply(next);
    this.draft = structuredClone(next);
    return next;
  }

  export() {
    return serializePack(this.draft);
  }
}
