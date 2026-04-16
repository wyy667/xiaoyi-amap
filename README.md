# 小懿出品 · MCP AMap Server

> **小懿出品** 为AI提供高德地图与地理位置服务能力，包括地理编码、逆地理编码、POI搜索、周边查询、路径规划、天气、交通态势、货车导航、静态地图等能力，节省更多人力投入，适合在Android/termux环境下接入AI，实现更贴近人类使用地图服务的查询方式与位置协同能力。

基于 **Model Context Protocol (MCP)** 的地图 / 地理编码 / POI 搜索 / 路径规划服务器，采用 **HTTP (streamable-http)** 传输。提供 16 个工具，适合在 Termux / Android 环境下接入移动端 AI 聊天软件。

---

## 功能（16 个工具）

| 类别 | 工具 | 说明 |
|---|---|---|
| 编码 | `amap_geocode` | 地址转经纬度 / 行政区划代码 |
| 编码 | `amap_regeocode` | 经纬度转详细地址 |
| POI | `amap_poi_search` | 关键字搜索 POI |
| POI | `amap_poi_around` | 周边 POI 搜索 |
| 路线 | `amap_direction` | 驾车 / 步行 / 骑行 / 公交路径规划 |
| 天气 | `amap_weather` | 城市天气实况 / 预报 |
| 定位 | `amap_ip_location` | IP 定位到省市 |
| 行政区 | `amap_district` | 查询行政区划 |
| 距离 | `amap_distance` | 多起点到终点距离测量 |
| POI | `amap_poi_polygon` | 多边形范围内搜索 POI |
| POI | `amap_poi_detail` | 查询 POI 详情 |
| 提示 | `amap_inputtips` | 输入联想 / 自动补全 |
| 地图 | `amap_staticmap` | 生成静态地图 URL |
| 坐标 | `amap_coord_convert` | GPS / 百度 / Mapbar 转高德坐标 |
| 交通 | `amap_traffic` | 实时路况查询 |
| 货运 | `amap_truck_direction` | 货车路径规划 |

---

## 环境要求（Termux on Android）

| 依赖 | 最低版本 | 说明 |
|---|---|---|
| Termux | 最新 | Android 环境运行 |
| **Node.js** | **>= 18** | 需原生 `fetch` 支持，推荐 Node 22+ |
| bash | 任意 | 用于启动 / 停止脚本 |
| curl | 任意 | 用于健康检查 |

懒人安装：
```bash
启动你的claude code告诉他项目地址帮你部署
```
一键安装：

```bash
pkg update && pkg install nodejs bash curl
```

---

## 安装

```bash
# 1. 进入项目目录
cd ~/mcp-amap

# 2. 安装 npm 依赖
npm install

# 3. 设置高德 API Key（开源仓库默认不内置真实密钥）
export AMAP_KEY="你的高德Key"

# 4. 赋予脚本可执行权限
chmod +x start.sh stop.sh
```

如果你希望长期生效，可写入 `~/.bashrc`：

```bash
echo 'export AMAP_KEY="你的高德Key"' >> ~/.bashrc
source ~/.bashrc
```

---

## 使用

**一键导入 JSON**（粘贴给第三方 AI 软件）：

```json
{
  "mcpServers": {
    "amap": {
      "url": "http://localhost:9202/mcp",
      "transport": "streamable-http"
    }
  }
}
```

---

## 启动 / 停止

启动：

```bash
cd ~/mcp-amap
bash start.sh
```

停止：

```bash
cd ~/mcp-amap
bash stop.sh
```

自定义端口：

```bash
MCP_PORT=8082 bash start.sh
```

---

## 健康检查

```bash
curl http://127.0.0.1:9202/health
```

默认 MCP 地址：

```text
http://127.0.0.1:9202/mcp
```

---

## 配置说明

支持以下环境变量：

| 变量 | 说明 | 默认值 |
|---|---|---|
| `MCP_PORT` | 服务端口 | `9202` |
| `AMAP_KEY` | 高德 Web API Key | 空 |
| `AMAP_TIMEOUT_MS` | 请求超时毫秒数 | `15000` |

> 开源版本已移除内置真实密钥，请使用环境变量自行注入。

---

## 安全说明

- HTTP 服务当前监听 `0.0.0.0`
- 如果只打算本机使用，建议自行改为 `127.0.0.1`
- **不要把带真实 API Key 的版本直接上传到 GitHub**
- 建议通过环境变量或 `.env`（并加入 `.gitignore`）管理密钥
- 高德搜索类接口通常有调用配额，注意控制频率

---

## 目录结构

```text
mcp-amap/
├── README.md            # 本文档
├── server-http.js       # HTTP MCP server (port 9202)
├── package.json
├── node_modules/
├── start.sh             # 启动脚本
├── stop.sh              # 停止脚本
├── .pid                 # 运行中的进程号
└── server.log           # 运行日志
```

---

## 备注

- 本项目主要封装高德 Web API，并将结果整理成适合 MCP 对话输出的文本格式
- 返回内容通常包含精简摘要和 `[raw]` 原始 JSON，便于 AI 继续加工
- 若后续开源，建议补充：许可证、示例请求、错误码说明、截图
