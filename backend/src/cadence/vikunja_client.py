"""Async httpx client for Vikunja REST API v1.

NOTE: Vikunja API v1 uses PUT to CREATE resources and POST to UPDATE resources.
"""

from __future__ import annotations

from typing import Any

import httpx


def _normalize_due_date(val: str | None) -> str | None:
    if not val:
        return None
    raw = val.strip()
    if raw.startswith("0001-01-01"):
        return None
    return raw


def _format_due_for_vikunja(val: str | None) -> str | None:
    if not val:
        return None
    raw = val.strip()
    if len(raw) == 10 and raw[4] == "-" and raw[7] == "-":
        return f"{raw}T00:00:00Z"
    if raw.endswith("Z") or "+" in raw[10:] or "-" in raw[10:]:
        return raw
    return raw + "Z"


def _map_task(raw: dict[str, Any]) -> dict[str, Any]:
    labels = [lbl.get("title", "") for lbl in (raw.get("labels") or []) if isinstance(lbl, dict)]
    return {
        "id": int(raw["id"]),
        "title": raw.get("title", ""),
        "description": raw.get("description") or None,
        "done": bool(raw.get("done", False)),
        "project_id": int(raw.get("project_id", 1)),
        "priority": int(raw.get("priority", 0)),
        "due_date": _normalize_due_date(raw.get("due_date")),
        "labels": [label for label in labels if label],
    }


class VikunjaClient:
    def __init__(self, base_url: str, api_token: str) -> None:
        self.base_url = base_url.rstrip("/")
        self.api_token = api_token

    def _headers(self) -> dict[str, str]:
        return {
            "Authorization": f"Bearer {self.api_token}",
            "Content-Type": "application/json",
            "Accept": "application/json",
        }

    async def ping(self) -> bool:
        try:
            async with httpx.AsyncClient(timeout=5.0) as client:
                resp = await client.get(f"{self.base_url}/info")
                return resp.status_code == 200
        except Exception:
            return False

    async def list_projects(self) -> list[dict[str, Any]]:
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.get(f"{self.base_url}/projects", headers=self._headers())
            resp.raise_for_status()
            items = resp.json() or []
        return [
            {
                "id": int(p["id"]),
                "title": p.get("title", ""),
                "hex_color": f"#{p['hex_color'].lstrip('#')}" if p.get("hex_color") else None,
                "description": p.get("description") or None,
            }
            for p in items
            if p.get("id", 0) > 0
        ]

    async def get_default_project_id(self) -> int:
        projects = await self.list_projects()
        for p in projects:
            if p["title"].lower() == "inbox":
                return p["id"]
        if projects:
            return projects[0]["id"]
        raise RuntimeError("No Vikunja projects found")

    async def list_tasks(
        self,
        *,
        project_id: int | None = None,
        filter_str: str | None = None,
        include_done: bool = False,
    ) -> list[dict[str, Any]]:
        params: dict[str, Any] = {"per_page": 200}
        filters: list[str] = []
        if not include_done:
            filters.append("done = false")
        if project_id is not None:
            filters.append(f"project_id = {project_id}")
        if filter_str:
            filters.append(f"({filter_str})")
        if filters:
            params["filter"] = " && ".join(filters)

        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.get(
                f"{self.base_url}/tasks",
                headers=self._headers(),
                params=params,
            )
            resp.raise_for_status()
            items = resp.json() or []
        return [_map_task(t) for t in items]

    async def get_task(self, task_id: int) -> dict[str, Any] | None:
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.get(
                f"{self.base_url}/tasks/{task_id}",
                headers=self._headers(),
            )
            if resp.status_code == 404:
                return None
            resp.raise_for_status()
            return _map_task(resp.json())

    async def create_task(
        self,
        *,
        title: str,
        project_id: int | None = None,
        description: str | None = None,
        due_date: str | None = None,
        priority: int | None = None,
        labels: list[str] | None = None,
    ) -> dict[str, Any]:
        pid = project_id if project_id is not None else await self.get_default_project_id()
        payload: dict[str, Any] = {"title": title}
        if description is not None:
            payload["description"] = description
        if due_date is not None:
            payload["due_date"] = _format_due_for_vikunja(due_date)
        if priority is not None:
            payload["priority"] = priority

        # Vikunja v1 API uses PUT to CREATE
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.put(
                f"{self.base_url}/projects/{pid}/tasks",
                headers=self._headers(),
                json=payload,
            )
            resp.raise_for_status()
            created = _map_task(resp.json())

        if labels:
            for lbl in labels:
                await self._attach_label_by_name(created["id"], lbl)
            refetched = await self.get_task(created["id"])
            if refetched:
                return refetched
        return created

    async def _attach_label_by_name(self, task_id: int, label_name: str) -> None:
        name = label_name.strip()
        if not name:
            return
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.get(f"{self.base_url}/labels", headers=self._headers())
            existing = resp.json() if resp.status_code == 200 else []
            label_id = None
            for lbl in existing or []:
                if lbl.get("title", "").lower() == name.lower():
                    label_id = lbl["id"]
                    break
            if label_id is None:
                c_resp = await client.put(
                    f"{self.base_url}/labels",
                    headers=self._headers(),
                    json={"title": name},
                )
                if c_resp.status_code in (200, 201):
                    label_id = c_resp.json()["id"]
            if label_id is not None:
                await client.put(
                    f"{self.base_url}/tasks/{task_id}/labels",
                    headers=self._headers(),
                    json={"label_id": label_id},
                )

    async def update_task(
        self,
        task_id: int,
        *,
        title: str | None = None,
        description: str | None = None,
        due_date: str | None = None,
        priority: int | None = None,
        done: bool | None = None,
        project_id: int | None = None,
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {}
        if title is not None:
            payload["title"] = title
        if description is not None:
            payload["description"] = description
        if due_date is not None:
            payload["due_date"] = (
                _format_due_for_vikunja(due_date) if due_date != "" else "0001-01-01T00:00:00Z"
            )
        if priority is not None:
            payload["priority"] = priority
        if done is not None:
            payload["done"] = done
        if project_id is not None:
            payload["project_id"] = project_id

        # Vikunja v1 API uses POST to UPDATE
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.post(
                f"{self.base_url}/tasks/{task_id}",
                headers=self._headers(),
                json=payload,
            )
            resp.raise_for_status()
            return _map_task(resp.json())

    async def delete_task(self, task_id: int) -> bool:
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.delete(
                f"{self.base_url}/tasks/{task_id}",
                headers=self._headers(),
            )
            if resp.status_code == 404:
                return False
            resp.raise_for_status()
            return True
