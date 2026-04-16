#!/data/data/com.termux/files/usr/bin/bash
DIR="$(cd "$(dirname "$0")" && pwd)"
PID_FILE="$DIR/.pid"

if [ -f "$PID_FILE" ]; then
  PID=$(cat "$PID_FILE")
  if kill -0 "$PID" 2>/dev/null; then
    kill "$PID"
    sleep 0.5
    kill -0 "$PID" 2>/dev/null && kill -9 "$PID" 2>/dev/null
    rm -f "$PID_FILE"
    echo "[amap-mcp] 已停止 (PID $PID)"
  else
    rm -f "$PID_FILE"
    echo "[amap-mcp] 进程已不存在，清理完毕"
  fi
else
  PID=$(ps aux 2>/dev/null | grep "mcp-amap/server-http.js" | grep -v grep | awk '{print $2}' | head -1)
  if [ -n "$PID" ]; then
    kill "$PID" 2>/dev/null
    echo "[amap-mcp] 已停止 (PID $PID)"
  else
    echo "[amap-mcp] 服务未运行"
  fi
fi
