"""Маленький клиент Chrome DevTools Protocol."""

from __future__ import annotations

import asyncio
import itertools
import json
from collections.abc import Callable

import websockets


class CDPError(RuntimeError):
    pass


class CDP:
    def __init__(self, ws):
        self._ws = ws
        self._ids = itertools.count(1)
        self._waiting: dict[int, asyncio.Future] = {}
        self.on_event: Callable[[dict], None] = lambda message: None
        self._reader = asyncio.create_task(self._read())

    @classmethod
    async def connect(cls, url: str, timeout: float = 10) -> CDP:
        # proxy=None: адрес локальный, системный прокси ему не нужен.
        return cls(await websockets.connect(url, max_size=None, open_timeout=timeout, proxy=None))

    async def send(self, method: str, session: str | None = None, **params) -> dict:
        if self._reader.done():
            raise CDPError("соединение с Chrome закрыто")
        i = next(self._ids)
        future = self._waiting[i] = asyncio.get_running_loop().create_future()
        message = {"id": i, "method": method, "params": params}
        if session:
            message["sessionId"] = session
        try:
            await self._ws.send(json.dumps(message))
            return await asyncio.wait_for(future, 30)
        except websockets.ConnectionClosed:
            raise CDPError("соединение с Chrome закрыто") from None
        except TimeoutError:
            raise CDPError(f"Chrome не ответил на {method}") from None
        finally:
            self._waiting.pop(i, None)

    async def _read(self) -> None:
        try:
            async for raw in self._ws:
                message = json.loads(raw)
                if "id" not in message:
                    self.on_event(message)
                    continue
                future = self._waiting.get(message["id"])
                if future and not future.done():
                    if "error" in message:
                        future.set_exception(CDPError(message["error"].get("message", "ошибка CDP")))
                    else:
                        future.set_result(message["result"])
        except websockets.ConnectionClosed:
            pass
        finally:
            for future in self._waiting.values():
                if not future.done():
                    future.set_exception(CDPError("соединение с Chrome закрыто"))

    async def close(self) -> None:
        await self._ws.close()
        await asyncio.gather(self._reader, return_exceptions=True)
