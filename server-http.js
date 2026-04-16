#!/usr/bin/env node
"use strict";

const { Server } = require("@modelcontextprotocol/sdk/server/index.js");
const { StreamableHTTPServerTransport } = require("@modelcontextprotocol/sdk/server/streamableHttp.js");
const express = require("express");
const {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} = require("@modelcontextprotocol/sdk/types.js");
const fs = require("fs");
const path = require("path");

const PORT = process.env.MCP_PORT || 9202;
const BASE_V3 = "https://restapi.amap.com/v3";
const BASE_V4 = "https://restapi.amap.com/v4";
const TIMEOUT_MS = Number(process.env.AMAP_TIMEOUT_MS || 15000);
// 高德 Web API Key：请自行设置环境变量 AMAP_KEY，开源仓库不要提交真实密钥
const KEY = process.env.AMAP_KEY || "";

function qs(params) {
  return Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== null && v !== "")
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join("&");
}

async function httpGet(url) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  let resp;
  try {
    resp = await fetch(url, { method: "GET", signal: ctrl.signal });
  } catch (e) {
    throw new Error(`请求失败: ${e.message || e}`);
  } finally {
    clearTimeout(t);
  }
  const text = await resp.text();
  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status}: ${text.slice(0, 500)}`);
  }
  let json;
  try { json = JSON.parse(text); } catch {
    throw new Error(`返回非 JSON: ${text.slice(0, 500)}`);
  }
  // v3 风格: status="1" 成功; v4 风格: errcode=0 成功
  if (json.status !== undefined && json.status !== "1") {
    throw new Error(`高德接口错误 [${json.infocode}]: ${json.info || "unknown"}`);
  }
  if (json.errcode !== undefined && json.errcode !== 0) {
    throw new Error(`高德接口错误 [${json.errcode}]: ${json.errmsg || "unknown"}`);
  }
  return json;
}

// ========== 工具实现 ==========

async function callGeocode({ address, city }) {
  const url = `${BASE_V3}/geocode/geo?${qs({ key: KEY, address, city, output: "JSON" })}`;
  const json = await httpGet(url);
  const list = (json.geocodes || []).map((g) => ({
    格式化地址: g.formatted_address,
    省: g.province,
    市: g.city,
    区: g.district,
    坐标: g.location,
    级别: g.level,
    行政区划代码: g.adcode,
  }));
  return { count: json.count, list, raw: json };
}

async function callRegeocode({ location, radius, extensions }) {
  const url = `${BASE_V3}/geocode/regeo?${qs({
    key: KEY, location, radius, extensions: extensions || "base", output: "JSON",
  })}`;
  const json = await httpGet(url);
  const r = json.regeocode || {};
  const ac = r.addressComponent || {};
  return {
    格式化地址: r.formatted_address,
    省: ac.province, 市: ac.city, 区: ac.district,
    乡镇: ac.township, 街道: (ac.streetNumber && ac.streetNumber.street) || "",
    门牌号: (ac.streetNumber && ac.streetNumber.number) || "",
    行政区划代码: ac.adcode, 城市编码: ac.citycode,
    raw: json,
  };
}

async function callPoiText({ keywords, city, types, page, offset }) {
  const url = `${BASE_V3}/place/text?${qs({
    key: KEY, keywords, city, types,
    page: page || 1, offset: offset || 10, output: "JSON",
  })}`;
  const json = await httpGet(url);
  const list = (json.pois || []).map((p) => ({
    名称: p.name, 类型: p.type, 地址: p.address,
    坐标: p.location, 电话: p.tel, 距离: p.distance,
    所在城市: p.cityname, 区县: p.adname,
  }));
  return { count: json.count, list, raw: json };
}

async function callPoiAround({ location, keywords, types, radius, page, offset }) {
  const url = `${BASE_V3}/place/around?${qs({
    key: KEY, location, keywords, types,
    radius: radius || 1000, page: page || 1, offset: offset || 10, output: "JSON",
  })}`;
  const json = await httpGet(url);
  const list = (json.pois || []).map((p) => ({
    名称: p.name, 类型: p.type, 地址: p.address,
    坐标: p.location, 距离: p.distance ? `${p.distance}m` : "",
    电话: p.tel,
  }));
  return { count: json.count, list, raw: json };
}

async function callDirection({ mode, origin, destination, city, cityd, strategy }) {
  const m = String(mode || "driving").toLowerCase();
  let url;
  if (m === "driving") {
    url = `${BASE_V3}/direction/driving?${qs({ key: KEY, origin, destination, strategy, output: "JSON" })}`;
  } else if (m === "walking") {
    url = `${BASE_V3}/direction/walking?${qs({ key: KEY, origin, destination, output: "JSON" })}`;
  } else if (m === "bicycling") {
    url = `${BASE_V4}/direction/bicycling?${qs({ key: KEY, origin, destination })}`;
  } else if (m === "transit") {
    if (!city) throw new Error("公交路径规划必须提供 city");
    url = `${BASE_V3}/direction/transit/integrated?${qs({
      key: KEY, origin, destination, city, cityd: cityd || city, output: "JSON",
    })}`;
  } else {
    throw new Error(`mode 必须是 driving|walking|bicycling|transit，收到: ${mode}`);
  }
  const json = await httpGet(url);
  // 提取常用字段
  const route = json.route || json.data || {};
  const paths = route.paths || (route.transits ? null : []);
  let summary = "";
  if (m === "transit" && route.transits) {
    summary = (route.transits || []).slice(0, 3).map((t, i) => {
      const segs = (t.segments || []).map((s) => {
        if (s.bus && s.bus.buslines && s.bus.buslines[0]) {
          const b = s.bus.buslines[0];
          return `${b.name}(${b.departure_stop && b.departure_stop.name}→${b.arrival_stop && b.arrival_stop.name})`;
        }
        if (s.walking && s.walking.distance) return `步行${s.walking.distance}m`;
        return "";
      }).filter(Boolean).join(" → ");
      return `方案${i + 1}: 用时${Math.round((t.duration || 0) / 60)}分钟, 距离${t.distance}m, 票价￥${t.cost || 0}\n  ${segs}`;
    }).join("\n");
  } else if (paths && paths.length) {
    summary = paths.slice(0, 3).map((p, i) => {
      const dist = p.distance ? `${(p.distance / 1000).toFixed(2)}km` : "?";
      const dur = p.duration ? `${Math.round(p.duration / 60)}分钟` : "?";
      return `方案${i + 1}: 距离${dist}, 用时${dur}${p.tolls ? `, 过路费￥${p.tolls}` : ""}`;
    }).join("\n");
  } else {
    summary = "(无路径)";
  }
  return { mode: m, summary, raw: json };
}

async function callWeather({ city, extensions }) {
  const url = `${BASE_V3}/weather/weatherInfo?${qs({
    key: KEY, city, extensions: extensions || "base", output: "JSON",
  })}`;
  const json = await httpGet(url);
  let body;
  if ((extensions || "base") === "all" && json.forecasts && json.forecasts[0]) {
    const f = json.forecasts[0];
    const days = (f.casts || []).map((d) =>
      `- ${d.date} ${d.week} ${d.dayweather}/${d.nightweather} ${d.nighttemp}~${d.daytemp}℃ ${d.daywind}风${d.daypower}级`
    ).join("\n");
    body = `【${f.province} ${f.city} 未来天气 (更新 ${f.reporttime})】\n${days}`;
  } else if (json.lives && json.lives[0]) {
    const l = json.lives[0];
    body = `【${l.province} ${l.city} 实况 (${l.reporttime})】\n` +
      `天气: ${l.weather}\n温度: ${l.temperature}℃\n` +
      `风向: ${l.winddirection} ${l.windpower}级\n湿度: ${l.humidity}%`;
  } else {
    body = "(无天气数据)";
  }
  return { body, raw: json };
}

async function callIpLocation({ ip }) {
  const url = `${BASE_V3}/ip?${qs({ key: KEY, ip, output: "JSON" })}`;
  const json = await httpGet(url);
  return {
    省: json.province, 市: json.city,
    城市编码: json.adcode, 矩形范围: json.rectangle,
    raw: json,
  };
}

async function callDistrict({ keywords, subdistrict, extensions, page, offset }) {
  const url = `${BASE_V3}/config/district?${qs({
    key: KEY, keywords,
    subdistrict: subdistrict !== undefined ? subdistrict : 1,
    extensions: extensions || "base",
    page: page || 1, offset: offset || 20, output: "JSON",
  })}`;
  const json = await httpGet(url);
  function flat(d, depth = 0) {
    const indent = "  ".repeat(depth);
    const head = `${indent}- ${d.name} (${d.adcode}, level=${d.level}${d.center ? `, center=${d.center}` : ""})`;
    const children = (d.districts || []).map((c) => flat(c, depth + 1)).join("\n");
    return children ? `${head}\n${children}` : head;
  }
  const list = (json.districts || []).map((d) => flat(d)).join("\n");
  return { count: json.count, list, raw: json };
}

async function callDistance({ origins, destination, type }) {
  const url = `${BASE_V3}/distance?${qs({
    key: KEY, origins, destination,
    type: type || 1, output: "JSON",
  })}`;
  const json = await httpGet(url);
  const list = (json.results || []).map((r) => ({
    起点序号: r.origin_id, 距离: `${r.distance}m`,
    用时: r.duration ? `${Math.round(r.duration / 60)}分钟` : "-",
  }));
  return { type: type || 1, list, raw: json };
}

async function callPoiPolygon({ polygon, keywords, types, page, offset }) {
  const url = `${BASE_V3}/place/polygon?${qs({
    key: KEY, polygon, keywords, types,
    page: page || 1, offset: offset || 10, output: "JSON",
  })}`;
  const json = await httpGet(url);
  const list = (json.pois || []).map((p) => ({
    名称: p.name, 类型: p.type, 地址: p.address,
    坐标: p.location, 电话: p.tel,
  }));
  return { count: json.count, list, raw: json };
}

async function callPoiDetail({ id }) {
  const url = `${BASE_V3}/place/detail?${qs({ key: KEY, id, output: "JSON" })}`;
  const json = await httpGet(url);
  const list = (json.pois || []).map((p) => ({
    名称: p.name, 类型: p.type, 地址: p.address,
    坐标: p.location, 电话: p.tel,
    评分: p.biz_ext && p.biz_ext.rating, 人均: p.biz_ext && p.biz_ext.cost,
    营业时间: p.business && p.business.opentime,
    所在城市: p.cityname, 区县: p.adname,
  }));
  return { list, raw: json };
}

async function callInputTips({ keywords, city, type, location, datatype }) {
  const url = `${BASE_V3}/assistant/inputtips?${qs({
    key: KEY, keywords, city, type, location,
    datatype: datatype || "all", output: "JSON",
  })}`;
  const json = await httpGet(url);
  const list = (json.tips || []).map((t) => ({
    名称: t.name, 地区: t.district, 地址: t.address,
    坐标: t.location || "(无坐标·行政区/公交)",
    POI_ID: t.id,
  }));
  return { count: json.count, list, raw: json };
}

function buildStaticMapUrl({ location, zoom, size, scale, markers, labels, paths, traffic }) {
  return `${BASE_V3}/staticmap?${qs({
    key: KEY, location, zoom: zoom || 10,
    size: size || "400*300", scale: scale || 1,
    markers, labels, paths, traffic,
  })}`;
}

async function callCoordConvert({ locations, coordsys }) {
  const url = `${BASE_V3}/assistant/coordinate/convert?${qs({
    key: KEY, locations, coordsys: coordsys || "gps", output: "JSON",
  })}`;
  const json = await httpGet(url);
  return { 转换后: json.locations, 源坐标系: coordsys || "gps", raw: json };
}

async function callTraffic({ mode, rectangle, location, radius, name, city, level, extensions }) {
  const m = String(mode || "").toLowerCase();
  let url;
  if (m === "rectangle") {
    if (!rectangle) throw new Error("rectangle 模式必须提供 rectangle 参数");
    url = `${BASE_V3}/traffic/status/rectangle?${qs({
      key: KEY, rectangle, level, extensions: extensions || "base", output: "JSON",
    })}`;
  } else if (m === "circle") {
    if (!location) throw new Error("circle 模式必须提供 location");
    url = `${BASE_V3}/traffic/status/circle?${qs({
      key: KEY, location, radius: radius || 1000,
      level, extensions: extensions || "base", output: "JSON",
    })}`;
  } else if (m === "road") {
    if (!name || !city) throw new Error("road 模式必须提供 name 和 city");
    url = `${BASE_V3}/traffic/status/road?${qs({
      key: KEY, name, city, level, extensions: extensions || "base", output: "JSON",
    })}`;
  } else {
    throw new Error(`mode 必须是 rectangle|circle|road，收到: ${mode}`);
  }
  const json = await httpGet(url);
  const e = json.trafficinfo && json.trafficinfo.evaluation || {};
  const summary =
    `状态描述: ${e.description || "-"}\n` +
    `综合评价: ${e.status || "-"} (1畅通 2缓慢 3拥堵 4严重拥堵)\n` +
    `拥堵指数: 严重${e.blocked || "-"} 拥堵${e.congested || "-"} 缓慢${e.slow || "-"} 畅通${e.unknown || "-"}`;
  return { mode: m, summary, raw: json };
}

async function callTruckDirection({ origin, destination, size, strategy, weight, height, width, load, axis }) {
  if (!size) throw new Error("货车类型 size 必填 (1-4, 1轻 2中 3重 4特)");
  const url = `${BASE_V3}/direction/truck?${qs({
    key: KEY, origin, destination, size,
    strategy: strategy !== undefined ? strategy : 1,
    weight, height, width, load, axis, output: "JSON",
  })}`;
  const json = await httpGet(url);
  const paths = (json.data && json.data.route && json.data.route.paths) || [];
  const summary = paths.slice(0, 3).map((p, i) => {
    const dist = p.distance ? `${(p.distance / 1000).toFixed(2)}km` : "?";
    const dur = p.duration ? `${Math.round(p.duration / 60)}分钟` : "?";
    return `方案${i + 1}: 距离${dist}, 用时${dur}${p.tolls ? `, 过路费￥${p.tolls}` : ""}${p.restriction !== undefined ? `, 限行${p.restriction}` : ""}`;
  }).join("\n") || "(无路径)";
  return { summary, raw: json };
}

// ========== 工具列表 ==========

const TOOLS = [
  {
    name: "amap_geocode",
    description: "【地理编码】把地址解析为经纬度坐标。返回格式化地址、省市区、坐标、行政区划代码。",
    inputSchema: {
      type: "object",
      properties: {
        address: { type: "string", description: "结构化地址，如 '北京市朝阳区阜通东大街6号'" },
        city: { type: "string", description: "可选，限定查询城市（中文/citycode/adcode）" },
      },
      required: ["address"],
    },
  },
  {
    name: "amap_regeocode",
    description: "【逆地理编码】把经纬度坐标解析为详细地址。",
    inputSchema: {
      type: "object",
      properties: {
        location: { type: "string", description: "经度,纬度，如 '116.481488,39.990464'（注意经度在前）" },
        radius: { type: "number", description: "搜索半径，米，0-3000，默认 1000" },
        extensions: { type: "string", enum: ["base", "all"], description: "base=基础信息, all=含周边POI/道路。默认 base" },
      },
      required: ["location"],
    },
  },
  {
    name: "amap_poi_search",
    description: "【POI 关键字搜索】按关键字搜索全国/指定城市的兴趣点（餐厅、酒店、景点等）。",
    inputSchema: {
      type: "object",
      properties: {
        keywords: { type: "string", description: "搜索关键字，如 '星巴克' '故宫'" },
        city: { type: "string", description: "可选，城市名/citycode/adcode，限定搜索范围" },
        types: { type: "string", description: "可选，POI 类型代码或中文，多个用 | 分隔" },
        page: { type: "number", description: "页码，默认 1" },
        offset: { type: "number", description: "每页条数，默认 10，最大 25" },
      },
      required: ["keywords"],
    },
  },
  {
    name: "amap_poi_around",
    description: "【POI 周边搜索】以一个坐标为中心，搜索周边 POI。",
    inputSchema: {
      type: "object",
      properties: {
        location: { type: "string", description: "中心点 经度,纬度" },
        keywords: { type: "string", description: "可选，搜索关键字" },
        types: { type: "string", description: "可选，POI 类型，多个用 | 分隔" },
        radius: { type: "number", description: "搜索半径(米)，默认 1000，最大 50000" },
        page: { type: "number", description: "页码，默认 1" },
        offset: { type: "number", description: "每页条数，默认 10" },
      },
      required: ["location"],
    },
  },
  {
    name: "amap_direction",
    description:
      "【路径规划】计算两点之间的路线，支持驾车/步行/骑行/公交。\n" +
      "- driving: 驾车\n- walking: 步行\n- bicycling: 骑行\n- transit: 公交（必须传 city）",
    inputSchema: {
      type: "object",
      properties: {
        mode: { type: "string", enum: ["driving", "walking", "bicycling", "transit"], description: "出行方式" },
        origin: { type: "string", description: "起点 经度,纬度" },
        destination: { type: "string", description: "终点 经度,纬度" },
        city: { type: "string", description: "公交模式必填，起点城市名/citycode" },
        cityd: { type: "string", description: "公交模式可选，终点城市，跨城用" },
        strategy: { type: "number", description: "驾车策略 0~9，默认 0(速度优先)" },
      },
      required: ["mode", "origin", "destination"],
    },
  },
  {
    name: "amap_weather",
    description: "【天气查询】按城市编码查询天气。extensions=base 实况，extensions=all 未来 4 天预报。",
    inputSchema: {
      type: "object",
      properties: {
        city: { type: "string", description: "城市的 adcode，如 110101（北京东城）；也支持城市名" },
        extensions: { type: "string", enum: ["base", "all"], description: "base=实况(默认), all=预报" },
      },
      required: ["city"],
    },
  },
  {
    name: "amap_ip_location",
    description: "【IP 定位】按 IP 查询所属省市；不传 ip 则返回请求方公网 IP 的归属。",
    inputSchema: {
      type: "object",
      properties: {
        ip: { type: "string", description: "可选，IPv4 地址" },
      },
    },
  },
  {
    name: "amap_district",
    description: "【行政区划查询】按关键字查询行政区，返回名称/adcode/中心点/下级区划。",
    inputSchema: {
      type: "object",
      properties: {
        keywords: { type: "string", description: "行政区名/adcode/citycode，如 '福建' '110000'" },
        subdistrict: { type: "number", description: "下级区划层级 0-3，默认 1" },
        extensions: { type: "string", enum: ["base", "all"], description: "all 返回区域边界polyline" },
        page: { type: "number" }, offset: { type: "number" },
      },
    },
  },
  {
    name: "amap_distance",
    description: "【距离测量】计算多个起点到一个终点的距离（米）和驾车时长。最多 100 个起点。",
    inputSchema: {
      type: "object",
      properties: {
        origins: { type: "string", description: "起点坐标，多个用 | 分隔，如 '116.481,39.990|116.434,39.901'" },
        destination: { type: "string", description: "终点 经度,纬度" },
        type: { type: "number", enum: [0, 1, 3], description: "0=直线, 1=驾车(默认), 3=步行" },
      },
      required: ["origins", "destination"],
    },
  },
  {
    name: "amap_poi_polygon",
    description: "【POI 多边形搜索】在指定多边形区域内搜索 POI。⚠️ 共享搜索配额(个人 100/日)。",
    inputSchema: {
      type: "object",
      properties: {
        polygon: { type: "string", description: "多边形顶点坐标，至少3点，用 | 分隔，如 '116.460,40.006|116.480,40.006|116.480,39.980|116.460,39.980'" },
        keywords: { type: "string", description: "可选关键字" },
        types: { type: "string", description: "可选 POI 类型" },
        page: { type: "number" }, offset: { type: "number" },
      },
      required: ["polygon"],
    },
  },
  {
    name: "amap_poi_detail",
    description: "【POI 详情】按 POI ID 查询详细信息（评分/人均/营业时间等）。ID 通常来自 poi_search/poi_around 结果。⚠️ 共享搜索配额。",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "POI ID，如 'B0FFH9TPXZ'" },
      },
      required: ["id"],
    },
  },
  {
    name: "amap_inputtips",
    description: "【输入提示】关键字自动补全，适合做搜索建议。⚠️ 共享搜索配额(个人 100/日)。",
    inputSchema: {
      type: "object",
      properties: {
        keywords: { type: "string", description: "待补全的字符" },
        city: { type: "string", description: "可选，限定城市" },
        type: { type: "string", description: "可选，POI 类型过滤" },
        location: { type: "string", description: "可选，中心点坐标，用于排序" },
        datatype: { type: "string", enum: ["all", "poi", "bus", "busline"], description: "默认 all" },
      },
      required: ["keywords"],
    },
  },
  {
    name: "amap_staticmap",
    description: "【静态地图】生成一张地图图片的 URL（含中心点/标注/路径/路况）。工具只返回 URL，AI 或客户端可直接展示或下载图片。",
    inputSchema: {
      type: "object",
      properties: {
        location: { type: "string", description: "中心点 经度,纬度。若提供 markers/paths 可省略" },
        zoom: { type: "number", description: "1-17，默认 10" },
        size: { type: "string", description: "宽*高，最大 1024*1024，默认 400*300" },
        scale: { type: "number", enum: [1, 2], description: "1=普通，2=高清" },
        markers: { type: "string", description: "标注，如 'mid,,A:116.481,39.990'" },
        labels: { type: "string", description: "文字标注" },
        paths: { type: "string", description: "路径叠加" },
        traffic: { type: "number", enum: [0, 1], description: "1=显示实时路况" },
      },
    },
  },
  {
    name: "amap_coord_convert",
    description: "【坐标转换】把 GPS/百度/Mapbar 坐标转成高德坐标（GCJ-02）。",
    inputSchema: {
      type: "object",
      properties: {
        locations: { type: "string", description: "坐标，多个用 ; 分隔，最多 40 组，如 '116.481,39.990;116.434,39.901'" },
        coordsys: { type: "string", enum: ["gps", "mapbar", "baidu", "autonavi"], description: "源坐标系，默认 gps" },
      },
      required: ["locations"],
    },
  },
  {
    name: "amap_traffic",
    description:
      "【交通态势】查询实时路况。\n" +
      "- mode=rectangle: 矩形区域（rectangle='左下;右上'）\n" +
      "- mode=circle: 圆形区域（location + radius）\n" +
      "- mode=road: 指定道路（name + city）",
    inputSchema: {
      type: "object",
      properties: {
        mode: { type: "string", enum: ["rectangle", "circle", "road"], description: "查询方式" },
        rectangle: { type: "string", description: "rectangle 模式：'左下经纬度;右上经纬度'，对角线 <10km" },
        location: { type: "string", description: "circle 模式：中心点" },
        radius: { type: "number", description: "circle 模式：半径(米)，默认 1000，最大 5000" },
        name: { type: "string", description: "road 模式：道路名" },
        city: { type: "string", description: "road 模式：城市名/adcode" },
        level: { type: "number", description: "道路等级 1-6" },
        extensions: { type: "string", enum: ["base", "all"] },
      },
      required: ["mode"],
    },
  },
  {
    name: "amap_truck_direction",
    description: "【货车路径规划】根据车型/载重/尺寸规划避让限行的货车路线。",
    inputSchema: {
      type: "object",
      properties: {
        origin: { type: "string", description: "起点 经度,纬度" },
        destination: { type: "string", description: "终点 经度,纬度" },
        size: { type: "number", enum: [1, 2, 3, 4], description: "1=轻型 2=中型 3=重型 4=特型（必填）" },
        strategy: { type: "number", description: "策略 1-9，默认 1" },
        weight: { type: "number", description: "车辆总重(吨)" },
        height: { type: "number", description: "车高(米)" },
        width: { type: "number", description: "车宽(米)" },
        load: { type: "number", description: "载重(吨)" },
        axis: { type: "number", description: "车轴数" },
      },
      required: ["origin", "destination", "size"],
    },
  },
];

function formatKV(obj) {
  return Object.entries(obj)
    .filter(([k]) => k !== "raw")
    .map(([k, v]) => `${k}: ${v || "(空)"}`)
    .join("\n");
}

function createMcpServer() {
  const server = new Server(
    { name: "amap", version: "1.0.0" },
    { capabilities: { tools: {} } }
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args = {} } = request.params;
    try {
      let text;
      if (name === "amap_geocode") {
        const r = await callGeocode(args);
        text = `【地理编码】共 ${r.count} 条\n` +
          r.list.map((x, i) => `--- ${i + 1} ---\n${formatKV(x)}`).join("\n") +
          `\n\n[raw] ${JSON.stringify(r.raw)}`;
      } else if (name === "amap_regeocode") {
        const r = await callRegeocode(args);
        text = `【逆地理编码】\n${formatKV(r)}\n\n[raw] ${JSON.stringify(r.raw)}`;
      } else if (name === "amap_poi_search") {
        const r = await callPoiText(args);
        text = `【POI 搜索】共 ${r.count} 条，本页 ${r.list.length} 条\n` +
          r.list.map((x, i) => `--- ${i + 1} ---\n${formatKV(x)}`).join("\n") +
          `\n\n[raw] ${JSON.stringify(r.raw)}`;
      } else if (name === "amap_poi_around") {
        const r = await callPoiAround(args);
        text = `【周边 POI】共 ${r.count} 条，本页 ${r.list.length} 条\n` +
          r.list.map((x, i) => `--- ${i + 1} ---\n${formatKV(x)}`).join("\n") +
          `\n\n[raw] ${JSON.stringify(r.raw)}`;
      } else if (name === "amap_direction") {
        const r = await callDirection(args);
        text = `【路径规划 · ${r.mode}】\n${r.summary}\n\n[raw] ${JSON.stringify(r.raw)}`;
      } else if (name === "amap_weather") {
        const r = await callWeather(args);
        text = `${r.body}\n\n[raw] ${JSON.stringify(r.raw)}`;
      } else if (name === "amap_ip_location") {
        const r = await callIpLocation(args);
        text = `【IP 定位】\n${formatKV(r)}\n\n[raw] ${JSON.stringify(r.raw)}`;
      } else if (name === "amap_district") {
        const r = await callDistrict(args);
        text = `【行政区划】共 ${r.count} 条\n${r.list}\n\n[raw] ${JSON.stringify(r.raw)}`;
      } else if (name === "amap_distance") {
        const r = await callDistance(args);
        text = `【距离测量 · type=${r.type}】\n` +
          r.list.map((x) => `起点${x.起点序号}: ${x.距离} / ${x.用时}`).join("\n") +
          `\n\n[raw] ${JSON.stringify(r.raw)}`;
      } else if (name === "amap_poi_polygon") {
        const r = await callPoiPolygon(args);
        text = `【多边形 POI 搜索】共 ${r.count} 条\n` +
          r.list.map((x, i) => `--- ${i + 1} ---\n${formatKV(x)}`).join("\n") +
          `\n\n[raw] ${JSON.stringify(r.raw)}`;
      } else if (name === "amap_poi_detail") {
        const r = await callPoiDetail(args);
        text = `【POI 详情】\n` +
          r.list.map((x) => formatKV(x)).join("\n---\n") +
          `\n\n[raw] ${JSON.stringify(r.raw)}`;
      } else if (name === "amap_inputtips") {
        const r = await callInputTips(args);
        text = `【输入提示】共 ${r.count} 条\n` +
          r.list.map((x, i) => `${i + 1}. ${x.名称} (${x.地区}) ${x.坐标}${x.POI_ID ? `  [id:${x.POI_ID}]` : ""}`).join("\n") +
          `\n\n[raw] ${JSON.stringify(r.raw)}`;
      } else if (name === "amap_staticmap") {
        const url = buildStaticMapUrl(args);
        text = `【静态地图 URL】\n${url}\n\n(直接访问即为 PNG 图片；可作为 Markdown 图片嵌入)`;
      } else if (name === "amap_coord_convert") {
        const r = await callCoordConvert(args);
        text = `【坐标转换】${r.源坐标系} → 高德 GCJ-02\n转换结果: ${r.转换后}\n\n[raw] ${JSON.stringify(r.raw)}`;
      } else if (name === "amap_traffic") {
        const r = await callTraffic(args);
        text = `【交通态势 · ${r.mode}】\n${r.summary}\n\n[raw] ${JSON.stringify(r.raw)}`;
      } else if (name === "amap_truck_direction") {
        const r = await callTruckDirection(args);
        text = `【货车路径规划】\n${r.summary}\n\n[raw] ${JSON.stringify(r.raw)}`;
      } else {
        throw new Error(`未知工具: ${name}`);
      }
      return { content: [{ type: "text", text }] };
    } catch (err) {
      return { content: [{ type: "text", text: `错误: ${err.message}` }], isError: true };
    }
  });

  return server;
}

const app = express();
app.use(express.json({ limit: "2mb" }));

app.get("/health", (_req, res) => {
  res.json({
    status: "ok",
    service: "amap-mcp",
    port: PORT,
    tools: TOOLS.map((t) => t.name),
    key_configured: !!KEY,
  });
});

app.post("/mcp", async (req, res) => {
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  const server = createMcpServer();
  await server.connect(transport);
  await transport.handleRequest(req, res, req.body);
  res.on("finish", () => server.close().catch(() => {}));
});

app.get("/mcp", async (req, res) => {
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  const server = createMcpServer();
  await server.connect(transport);
  await transport.handleRequest(req, res);
  res.on("finish", () => server.close().catch(() => {}));
});

app.delete("/mcp", (_req, res) => {
  res.status(405).json({ error: "不支持 DELETE" });
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(`[amap-mcp] 服务已启动 http://0.0.0.0:${PORT}/mcp`);
  console.log(`[amap-mcp] PID: ${process.pid}`);
  const pidFile = path.join(__dirname, ".pid");
  fs.writeFileSync(pidFile, String(process.pid));
});

process.on("SIGTERM", () => {
  const pidFile = path.join(__dirname, ".pid");
  try { fs.unlinkSync(pidFile); } catch {}
  process.exit(0);
});
