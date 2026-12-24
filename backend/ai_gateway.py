"""Provider-neutral async AI gateway with SSE streaming, bounded retries, and task-based model routing."""
from __future__ import annotations

import asyncio
import base64
from dataclasses import dataclass, field
from datetime import datetime, timezone
from decimal import Decimal
from email.utils import parsedate_to_datetime
import json
import os
import random
import sqlite3
from typing import Any, AsyncIterator, Awaitable, Callable, Literal, Protocol, runtime_checkable

import httpx
from pydantic import BaseModel, Field

import budget

Tier = Literal["fast", "deep"]
EventType = Literal["delta", "tool_call", "tool_result", "proposal", "done", "error"]

DEFAULT_TASK_TIERS: dict[str, Tier] = {
    "tutor_hint": "fast",
    "tutor_explain": "fast",
    "classify": "fast",
    "tutor_feedback": "deep",
    "tutor_photo": "deep",
    "exam_grader": "deep",
    "cold_start_derivation": "deep",
    "socratic_interrogator": "fast",
    "standard_tutor": "fast",
    "context_tutor": "fast",
    "learning_tutor": "fast",
    "tutor": "fast",
    "plan": "deep",
    "guide": "deep",
    "solution": "deep",
    "questions": "deep",
    "textbook_extract": "deep",
    "drill_seed": "deep",
    "reformat_math_first": "deep",
}


class RoutingSettings(BaseModel):
    fast_model: str = Field(default="", max_length=120)
    deep_model: str = Field(default="", max_length=120)
    task_tiers: dict[str, Tier] = Field(default_factory=lambda: dict(DEFAULT_TASK_TIERS))


def default_routing_settings() -> RoutingSettings:
    env_default = os.getenv("PERSONAL_OS_MODEL", "").strip()
    fast = os.getenv("PERSONAL_OS_FAST_MODEL", "").strip() or env_default or "gpt-4o-mini"
    deep = os.getenv("PERSONAL_OS_DEEP_MODEL", "").strip() or env_default or "gpt-4o"
    return RoutingSettings(
        fast_model=fast,
        deep_model=deep,
        task_tiers=dict(DEFAULT_TASK_TIERS),
    )


def load_routing_settings(conn: sqlite3.Connection) -> RoutingSettings:
    defaults = default_routing_settings()
    row = conn.execute("SELECT settings FROM ai_routing_settings WHERE id=1").fetchone()
    if not row:
        return defaults
    stored = RoutingSettings.model_validate_json(row[0])
    merged_tiers = dict(DEFAULT_TASK_TIERS)
    merged_tiers.update(stored.task_tiers)
    return RoutingSettings(
        fast_model=stored.fast_model.strip() or defaults.fast_model,
        deep_model=stored.deep_model.strip() or defaults.deep_model,
        task_tiers=merged_tiers,
    )


def save_routing_settings(conn: sqlite3.Connection, settings: RoutingSettings) -> RoutingSettings:
    defaults = default_routing_settings()
    merged_tiers = dict(DEFAULT_TASK_TIERS)
    merged_tiers.update(settings.task_tiers)
    normalized = RoutingSettings(
        fast_model=settings.fast_model.strip() or defaults.fast_model,
        deep_model=settings.deep_model.strip() or defaults.deep_model,
        task_tiers=merged_tiers,
    )
    conn.execute(
        "INSERT INTO ai_routing_settings(id, settings) VALUES(1, ?) "
        "ON CONFLICT(id) DO UPDATE SET settings=excluded.settings",
        (normalized.model_dump_json(),),
    )
    return normalized


def resolve_model_for_task(
    settings: RoutingSettings,
    *,
    task: str,
    persona: str | None = None,
    mode: str | None = None,
    has_attachment: bool = False,
    tier_override: Tier | None = None,
) -> tuple[str, Tier]:
    """Select (model, tier) deterministically from routing settings and task characteristics."""
    if tier_override is not None:
        tier: Tier = tier_override
    elif has_attachment:
        tier = settings.task_tiers.get("tutor_photo", "deep")
    elif persona in ("exam_grader", "cold_start_derivation"):
        tier = settings.task_tiers.get(persona, "deep")
    elif mode == "feedback":
        tier = settings.task_tiers.get("tutor_feedback", "deep")
    elif mode == "hint":
        tier = settings.task_tiers.get("tutor_hint", "fast")
    elif mode == "explain":
        tier = settings.task_tiers.get("tutor_explain", "fast")
    else:
        tier = settings.task_tiers.get(task, "deep" if task in ("guide", "solution", "questions", "textbook_extract", "drill_seed", "plan", "reformat_math_first") else "fast")

    defaults = default_routing_settings()
    model = (settings.fast_model or defaults.fast_model) if tier == "fast" else (settings.deep_model or defaults.deep_model)
    return model, tier


@dataclass
class ToolCallRequest:
    call_id: str
    name: str
    arguments: dict[str, Any]


@dataclass
class GatewayEvent:
    event: EventType
    data: dict[str, Any]

    def to_sse(self) -> str:
        return format_sse(self.event, self.data)


@dataclass
class GatewayRequest:
    task: str
    instructions: str
    input_items: list[dict[str, Any]]
    model: str
    allow_cloud: bool = True
    tools: list[dict[str, Any]] = field(default_factory=list)
    attachment: tuple[str, str, bytes] | None = None
    json_schema: tuple[str, dict[str, Any]] | None = None
    max_output_tokens: int = 4000
    metadata: dict[str, Any] = field(default_factory=dict)


@dataclass
class GatewayResponse:
    text: str
    model: str
    usage: dict[str, Any] = field(default_factory=dict)
    tool_calls: list[ToolCallRequest] = field(default_factory=list)
    response_id: str | None = None


def format_sse(event: str, data: dict[str, Any]) -> str:
    payload = json.dumps(data, ensure_ascii=False)
    return f"event: {event}\ndata: {payload}\n\n"


def parse_retry_after(header_value: str | None, *, cap_seconds: float = 10.0, now: datetime | None = None) -> float | None:
    """Parse HTTP Retry-After header (seconds or HTTP-date) capped at `cap_seconds`."""
    if not header_value:
        return None
    raw = header_value.strip()
    if not raw:
        return None
    try:
        secs = float(raw)
        if secs < 0:
            return 0.0
        return min(secs, cap_seconds)
    except ValueError:
        pass
    try:
        dt = parsedate_to_datetime(raw)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        ref = now or datetime.now(timezone.utc)
        delta = (dt - ref).total_seconds()
        return min(max(delta, 0.0), cap_seconds)
    except (TypeError, ValueError, OverflowError):
        return None


def compute_backoff_delay(
    attempt: int,
    *,
    retry_after: float | None = None,
    base_delay: float = 0.5,
    max_delay: float = 8.0,
    cap_seconds: float = 10.0,
    rng: Callable[[], float] | None = None,
) -> float:
    """Compute bounded retry delay: honor Retry-After when present, else exponential backoff + jitter."""
    if retry_after is not None:
        return min(max(retry_after, 0.0), cap_seconds)
    exp = min(base_delay * (2 ** attempt), max_delay)
    rand_fn = rng or random.random
    jitter = rand_fn() * min(exp * 0.5, 1.0)
    return min(exp + jitter, cap_seconds)


class GatewayError(RuntimeError):
    def __init__(self, message: str, *, status_code: int = 502, retryable: bool = False):
        super().__init__(message)
        self.status_code = status_code
        self.retryable = retryable


@runtime_checkable
class AIProvider(Protocol):
    def is_configured(self) -> bool: ...

    async def complete(self, request: GatewayRequest) -> GatewayResponse: ...

    async def stream_complete(self, request: GatewayRequest) -> AsyncIterator[GatewayEvent]: ...


def _is_retryable_status(status_code: int) -> bool:
    return status_code == 429 or 500 <= status_code < 600


def _merge_usage(a: dict[str, Any], b: dict[str, Any]) -> dict[str, Any]:
    if not a:
        return dict(b or {})
    if not b:
        return dict(a)
    out = dict(a)
    for k in ("input_tokens", "output_tokens", "total_tokens"):
        if isinstance(a.get(k), int) or isinstance(b.get(k), int):
            out[k] = int(a.get(k) or 0) + int(b.get(k) or 0)
    a_det = a.get("input_tokens_details") if isinstance(a.get("input_tokens_details"), dict) else {}
    b_det = b.get("input_tokens_details") if isinstance(b.get("input_tokens_details"), dict) else {}
    if "cached_tokens" in a_det or "cached_tokens" in b_det:
        out["input_tokens_details"] = {
            **a_det,
            **b_det,
            "cached_tokens": int(a_det.get("cached_tokens") or 0) + int(b_det.get("cached_tokens") or 0),
        }
    return out


class OpenAIProvider:
    """Async OpenAI Responses API provider with SSE streaming and bounded 429/5xx retries."""

    def __init__(
        self,
        *,
        api_key: str | None = None,
        base_url: str = "https://api.openai.com/v1/responses",
        timeout: float = 90.0,
        max_retries: int = 3,
        base_delay: float = 0.5,
        max_delay: float = 8.0,
        retry_after_cap: float = 10.0,
        sleep_fn: Callable[[float], Awaitable[None]] | None = None,
        rng: Callable[[], float] | None = None,
        transport: httpx.AsyncBaseTransport | None = None,
    ):
        self._api_key = api_key
        self.base_url = base_url
        self.timeout = timeout
        self.max_retries = max_retries
        self.base_delay = base_delay
        self.max_delay = max_delay
        self.retry_after_cap = retry_after_cap
        self._sleep = sleep_fn or asyncio.sleep
        self._rng = rng
        self._transport = transport

    def _resolve_api_key(self) -> str:
        return (self._api_key if self._api_key is not None else os.getenv("OPENAI_API_KEY", "")).strip()

    def is_configured(self) -> bool:
        return bool(self._resolve_api_key() and (os.getenv("PERSONAL_OS_MODEL") or os.getenv("PERSONAL_OS_FAST_MODEL") or os.getenv("PERSONAL_OS_DEEP_MODEL")))

    def _build_body(self, request: GatewayRequest, *, stream: bool) -> dict[str, Any]:
        input_items = list(request.input_items)
        if request.attachment and input_items:
            filename, mime, raw = request.attachment
            encoded = base64.b64encode(raw).decode("ascii")
            url = f"data:{mime};base64,{encoded}"
            part = (
                {"type": "input_file", "filename": filename, "file_data": url}
                if mime == "application/pdf"
                else {"type": "input_image", "image_url": url}
            )
            last = dict(input_items[-1])
            if isinstance(last.get("content"), list):
                last["content"] = [*last["content"], part]
            else:
                last["content"] = [{"type": "input_text", "text": str(last.get("content", ""))}, part]
            input_items[-1] = last

        body: dict[str, Any] = {
            "model": request.model,
            "instructions": request.instructions,
            "input": input_items,
            "max_output_tokens": request.max_output_tokens,
            "store": False,
            "stream": stream,
        }
        if request.tools:
            body["tools"] = request.tools
        if request.json_schema:
            name, schema = request.json_schema
            body["text"] = {
                "format": {
                    "type": "json_schema",
                    "name": name,
                    "schema": schema,
                    "strict": False,
                }
            }
        return body

    def _client(self) -> httpx.AsyncClient:
        kwargs: dict[str, Any] = {"timeout": self.timeout}
        if self._transport is not None:
            kwargs["transport"] = self._transport
        return httpx.AsyncClient(**kwargs)

    def _headers(self) -> dict[str, str]:
        key = self._resolve_api_key()
        if not key:
            raise ValueError("Set OPENAI_API_KEY in the backend environment")
        return {"Authorization": f"Bearer {key}", "Content-Type": "application/json"}

    async def complete(self, request: GatewayRequest) -> GatewayResponse:
        if not request.allow_cloud:
            raise ValueError("Explicit cloud permission required")
        headers = self._headers()
        body = self._build_body(request, stream=False)

        async with self._client() as client:
            for attempt in range(self.max_retries + 1):
                try:
                    response = await client.post(self.base_url, headers=headers, json=body)
                except httpx.TransportError as exc:
                    if attempt < self.max_retries:
                        delay = compute_backoff_delay(
                            attempt,
                            base_delay=self.base_delay,
                            max_delay=self.max_delay,
                            cap_seconds=self.retry_after_cap,
                            rng=self._rng,
                        )
                        await self._sleep(delay)
                        continue
                    raise GatewayError(f"Provider network error: {exc}", status_code=503, retryable=True) from exc

                if _is_retryable_status(response.status_code):
                    if attempt < self.max_retries:
                        retry_after = parse_retry_after(
                            response.headers.get("Retry-After"),
                            cap_seconds=self.retry_after_cap,
                        )
                        delay = compute_backoff_delay(
                            attempt,
                            retry_after=retry_after,
                            base_delay=self.base_delay,
                            max_delay=self.max_delay,
                            cap_seconds=self.retry_after_cap,
                            rng=self._rng,
                        )
                        await self._sleep(delay)
                        continue
                    raise GatewayError(
                        f"Provider returned retryable status {response.status_code} after {self.max_retries + 1} attempts",
                        status_code=response.status_code,
                        retryable=True,
                    )

                if response.status_code >= 400:
                    raise GatewayError(
                        f"Provider request failed with status {response.status_code}",
                        status_code=response.status_code,
                        retryable=False,
                    )

                data = response.json()
                return self._parse_response_payload(data, default_model=request.model)

        raise GatewayError("Provider request exhausted retries", status_code=503, retryable=True)

    @staticmethod
    def _parse_response_payload(data: dict[str, Any], *, default_model: str) -> GatewayResponse:
        status = data.get("status")
        if status and status != "completed":
            raise ValueError(f"Provider response did not complete (status={status})")
        text_parts: list[str] = []
        tool_calls: list[ToolCallRequest] = []
        for item in data.get("output", []):
            itype = item.get("type")
            if itype == "message":
                for part in item.get("content", []):
                    if part.get("type") == "output_text":
                        text_parts.append(part.get("text", ""))
            elif itype == "function_call":
                raw_args = item.get("arguments", "{}")
                try:
                    parsed_args = json.loads(raw_args) if isinstance(raw_args, str) else dict(raw_args or {})
                except (ValueError, TypeError):
                    parsed_args = {}
                tool_calls.append(
                    ToolCallRequest(
                        call_id=str(item.get("call_id") or item.get("id") or f"call_{len(tool_calls)+1}"),
                        name=str(item.get("name") or ""),
                        arguments=parsed_args,
                    )
                )
        return GatewayResponse(
            text="".join(text_parts),
            model=str(data.get("model") or default_model),
            usage=dict(data.get("usage") or {}),
            tool_calls=tool_calls,
            response_id=data.get("id"),
        )

    async def stream_complete(self, request: GatewayRequest) -> AsyncIterator[GatewayEvent]:
        if not request.allow_cloud:
            raise ValueError("Explicit cloud permission required")
        headers = self._headers()
        body = self._build_body(request, stream=True)

        async with self._client() as client:
            for attempt in range(self.max_retries + 1):
                try:
                    async with client.stream("POST", self.base_url, headers=headers, json=body) as response:
                        if _is_retryable_status(response.status_code):
                            retry_after = parse_retry_after(
                                response.headers.get("Retry-After"),
                                cap_seconds=self.retry_after_cap,
                            )
                            await response.aread()
                            if attempt < self.max_retries:
                                delay = compute_backoff_delay(
                                    attempt,
                                    retry_after=retry_after,
                                    base_delay=self.base_delay,
                                    max_delay=self.max_delay,
                                    cap_seconds=self.retry_after_cap,
                                    rng=self._rng,
                                )
                                await self._sleep(delay)
                                continue
                            raise GatewayError(
                                f"Provider returned retryable status {response.status_code} after {self.max_retries + 1} attempts",
                                status_code=response.status_code,
                                retryable=True,
                            )

                        if response.status_code >= 400:
                            await response.aread()
                            raise GatewayError(
                                f"Provider stream failed with status {response.status_code}",
                                status_code=response.status_code,
                                retryable=False,
                            )

                        emitted_text: list[str] = []
                        tool_calls: list[dict[str, Any]] = []
                        seen_calls: set[str] = set()
                        final_usage: dict[str, Any] = {}
                        final_model: str = request.model
                        current_event_name: str | None = None

                        async for raw_line in response.aiter_lines():
                            line = raw_line.strip()
                            if not line:
                                current_event_name = None
                                continue
                            if line.startswith("event:"):
                                current_event_name = line[6:].strip()
                                continue
                            if not line.startswith("data:"):
                                continue
                            payload_str = line[5:].strip()
                            if payload_str == "[DONE]":
                                break
                            try:
                                payload = json.loads(payload_str)
                            except ValueError:
                                continue

                            ev_type = payload.get("type") or current_event_name or ""
                            if ev_type == "response.output_text.delta":
                                chunk = str(payload.get("delta") or "")
                                if chunk:
                                    emitted_text.append(chunk)
                                    yield GatewayEvent("delta", {"text": chunk})
                            elif ev_type == "response.output_item.done":
                                item = payload.get("item") or {}
                                if item.get("type") == "function_call":
                                    call_id = str(item.get("call_id") or item.get("id") or f"call_{len(tool_calls)+1}")
                                    if call_id not in seen_calls:
                                        seen_calls.add(call_id)
                                        raw_args = item.get("arguments", "{}")
                                        try:
                                            args = json.loads(raw_args) if isinstance(raw_args, str) else dict(raw_args or {})
                                        except (ValueError, TypeError):
                                            args = {}
                                        call_obj = {"call_id": call_id, "name": str(item.get("name") or ""), "arguments": args}
                                        tool_calls.append(call_obj)
                                        yield GatewayEvent("tool_call", call_obj)
                            elif ev_type == "response.completed":
                                resp_obj = payload.get("response") or {}
                                final_model = str(resp_obj.get("model") or final_model)
                                final_usage = dict(resp_obj.get("usage") or final_usage)
                                # Capture any function calls or text if provider sent them only in completed payload
                                for item in resp_obj.get("output", []):
                                    if item.get("type") == "function_call":
                                        call_id = str(item.get("call_id") or item.get("id") or f"call_{len(tool_calls)+1}")
                                        if call_id not in seen_calls:
                                            seen_calls.add(call_id)
                                            raw_args = item.get("arguments", "{}")
                                            try:
                                                args = json.loads(raw_args) if isinstance(raw_args, str) else dict(raw_args or {})
                                            except (ValueError, TypeError):
                                                args = {}
                                            call_obj = {"call_id": call_id, "name": str(item.get("name") or ""), "arguments": args}
                                            tool_calls.append(call_obj)
                                            yield GatewayEvent("tool_call", call_obj)
                                    elif item.get("type") == "message" and not emitted_text:
                                        for part in item.get("content", []):
                                            if part.get("type") == "output_text" and part.get("text"):
                                                chunk = str(part["text"])
                                                emitted_text.append(chunk)
                                                yield GatewayEvent("delta", {"text": chunk})
                            elif ev_type in ("error", "response.failed"):
                                msg = str((payload.get("error") or {}).get("message") or payload.get("message") or "Provider stream error")
                                yield GatewayEvent("error", {"message": msg})
                                return

                        yield GatewayEvent(
                            "done",
                            {
                                "text": "".join(emitted_text),
                                "model": final_model,
                                "usage": final_usage,
                                "tool_calls": tool_calls,
                            },
                        )
                        return
                except httpx.TransportError as exc:
                    if attempt < self.max_retries:
                        delay = compute_backoff_delay(
                            attempt,
                            base_delay=self.base_delay,
                            max_delay=self.max_delay,
                            cap_seconds=self.retry_after_cap,
                            rng=self._rng,
                        )
                        await self._sleep(delay)
                        continue
                    raise GatewayError(f"Provider network error: {exc}", status_code=503, retryable=True) from exc


@dataclass
class MockTurn:
    """One scripted provider response turn for deterministic unit & E2E tests."""

    chunks: list[str] = field(default_factory=list)
    tool_calls: list[ToolCallRequest] = field(default_factory=list)
    usage: dict[str, Any] = field(default_factory=lambda: {"input_tokens": 120, "output_tokens": 45})
    model: str | None = None


class MockAIProvider:
    """Deterministic zero-network AIProvider for unit tests and offline verification."""

    def __init__(self, turns: list[MockTurn] | None = None):
        self._turns: list[MockTurn] = list(turns or [])
        self.requests: list[GatewayRequest] = []

    def is_configured(self) -> bool:
        return True

    def _next_turn(self, request: GatewayRequest) -> MockTurn:
        self.requests.append(request)
        if self._turns:
            return self._turns.pop(0)
        return MockTurn(
            chunks=["Deterministic mock response."],
            usage={"input_tokens": 100, "output_tokens": 25},
            model=request.model,
        )

    async def complete(self, request: GatewayRequest) -> GatewayResponse:
        if not request.allow_cloud:
            raise ValueError("Explicit cloud permission required")
        turn = self._next_turn(request)
        return GatewayResponse(
            text="".join(turn.chunks),
            model=turn.model or request.model,
            usage=dict(turn.usage),
            tool_calls=list(turn.tool_calls),
        )

    async def stream_complete(self, request: GatewayRequest) -> AsyncIterator[GatewayEvent]:
        if not request.allow_cloud:
            raise ValueError("Explicit cloud permission required")
        turn = self._next_turn(request)
        for chunk in turn.chunks:
            if chunk:
                yield GatewayEvent("delta", {"text": chunk})
        serialized_calls: list[dict[str, Any]] = []
        for tc in turn.tool_calls:
            obj = {"call_id": tc.call_id, "name": tc.name, "arguments": tc.arguments}
            serialized_calls.append(obj)
            yield GatewayEvent("tool_call", obj)
        yield GatewayEvent(
            "done",
            {
                "text": "".join(turn.chunks),
                "model": turn.model or request.model,
                "usage": dict(turn.usage),
                "tool_calls": serialized_calls,
            },
        )


_ACTIVE_PROVIDER: AIProvider | None = None


def get_provider() -> AIProvider:
    if _ACTIVE_PROVIDER is not None:
        return _ACTIVE_PROVIDER
    return OpenAIProvider()


def set_provider(provider: AIProvider | None) -> None:
    global _ACTIVE_PROVIDER
    _ACTIVE_PROVIDER = provider


def reset_provider() -> None:
    global _ACTIVE_PROVIDER
    _ACTIVE_PROVIDER = None


def log_ai_event_and_cost(
    conn: sqlite3.Connection,
    *,
    module_id: int | None,
    task: str,
    model: str,
    usage: dict[str, Any],
) -> Decimal | None:
    """Persist ai_event row and compute exact Decimal cost via budget.estimate when model is priced."""
    conn.execute(
        "INSERT INTO ai_event(module_id, task, model, usage) VALUES(?, ?, ?, ?)",
        (module_id, task, model, json.dumps(usage or {})),
    )
    row = conn.execute("SELECT settings FROM budget_settings WHERE id=1").fetchone()
    settings = budget.BudgetSettings.model_validate_json(row[0]) if row else budget.BudgetSettings()
    return budget.estimate(usage or {}, settings.prices.get(model))
