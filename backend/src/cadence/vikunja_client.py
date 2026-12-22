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


def _normalize_hex(val: str | None) -> str | None:
    if not val:
        return None
    cleaned = val.strip().lstrip("#")
    return f"#{cleaned}" if len(cleaned) == 6 else None


def _map_label(raw: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": int(raw["id"]),
        "title": raw.get("title", ""),
        "hex_color": _normalize_hex(raw.get("hex_color")) or "#5B8DEF",
    }


def _map_task(raw: dict[str, Any]) -> dict[str, Any]:
    raw_labels = raw.get("labels") or []
    label_items = [_map_label(lbl) for lbl in raw_labels if isinstance(lbl, dict) and lbl.get("id")]
    labels = [item["title"] for item in label_items if item["title"]]

    related = raw.get("related_tasks") or {}
    raw_subtasks = related.get("subtask") or [] if isinstance(related, dict) else []
    subtasks = [
        {
            "id": int(st["id"]),
            "title": st.get("title", ""),
            "done": bool(st.get("done", False)),
            "project_id": int(st.get("project_id", raw.get("project_id", 1))),
        }
        for st in raw_subtasks
        if isinstance(st, dict) and st.get("id")
    ]

    return {
        "id": int(raw["id"]),
        "title": raw.get("title", ""),
        "description": raw.get("description") or None,
        "done": bool(raw.get("done", False)),
        "project_id": int(raw.get("project_id", 1)),
        "priority": int(raw.get("priority", 0)),
        "due_date": _normalize_due_date(raw.get("due_date")),
        "hex_color": _normalize_hex(raw.get("hex_color")),
        "is_favorite": bool(raw.get("is_favorite", False)),
        "repeat_after": int(raw.get("repeat_after", 0) or 0),
        "repeat_mode": int(raw.get("repeat_mode", 0) or 0),
        "bucket_id": int(raw.get("bucket_id", 0) or 0),
        "created": raw.get("created") or None,
        "labels": labels,
        "label_items": label_items,
        "subtasks": subtasks,
    }


def _map_project(raw: dict[str, Any]) -> dict[str, Any]:
    kanban_view_id = None
    for v in raw.get("views") or []:
        if isinstance(v, dict) and v.get("view_kind") == "kanban":
            kanban_view_id = int(v["id"])
            break
    return {
        "id": int(raw["id"]),
        "title": raw.get("title", ""),
        "hex_color": _normalize_hex(raw.get("hex_color")),
        "description": raw.get("description") or None,
        "is_archived": bool(raw.get("is_archived", False)),
        "is_favorite": bool(raw.get("is_favorite", False)),
        "kanban_view_id": kanban_view_id,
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

    # ------------------------------------------------------------------
    # Projects
    # ------------------------------------------------------------------
    async def list_projects(self, include_archived: bool = False) -> list[dict[str, Any]]:
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.get(f"{self.base_url}/projects", headers=self._headers())
            resp.raise_for_status()
            items = resp.json() or []
        mapped = [_map_project(p) for p in items if int(p.get("id", 0)) > 0]
        if not include_archived:
            mapped = [p for p in mapped if not p["is_archived"]]
        return mapped

    async def get_project(self, project_id: int) -> dict[str, Any] | None:
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.get(
                f"{self.base_url}/projects/{project_id}",
                headers=self._headers(),
            )
            if resp.status_code == 404:
                return None
            resp.raise_for_status()
            return _map_project(resp.json())

    async def create_project(
        self,
        *,
        title: str,
        hex_color: str | None = None,
        description: str | None = None,
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {"title": title}
        if hex_color is not None:
            payload["hex_color"] = hex_color.lstrip("#")
        if description is not None:
            payload["description"] = description
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.put(
                f"{self.base_url}/projects",
                headers=self._headers(),
                json=payload,
            )
            resp.raise_for_status()
            return _map_project(resp.json())

    async def update_project(
        self,
        project_id: int,
        *,
        title: str | None = None,
        hex_color: str | None = None,
        description: str | None = None,
        is_archived: bool | None = None,
        is_favorite: bool | None = None,
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {}
        if title is not None:
            payload["title"] = title
        if hex_color is not None:
            payload["hex_color"] = hex_color.lstrip("#")
        if description is not None:
            payload["description"] = description
        if is_archived is not None:
            payload["is_archived"] = is_archived
        if is_favorite is not None:
            payload["is_favorite"] = is_favorite
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.post(
                f"{self.base_url}/projects/{project_id}",
                headers=self._headers(),
                json=payload,
            )
            resp.raise_for_status()
            return _map_project(resp.json())

    async def delete_project(self, project_id: int) -> bool:
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.delete(
                f"{self.base_url}/projects/{project_id}",
                headers=self._headers(),
            )
            if resp.status_code == 404:
                return False
            resp.raise_for_status()
            return True

    async def get_default_project_id(self) -> int:
        projects = await self.list_projects()
        for p in projects:
            if p["title"].lower() == "inbox":
                return p["id"]
        if projects:
            return projects[0]["id"]
        raise RuntimeError("No Vikunja projects found")

    # ------------------------------------------------------------------
    # Kanban Views & Buckets
    # ------------------------------------------------------------------
    async def get_kanban_view(self, project_id: int) -> dict[str, Any] | None:
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.get(
                f"{self.base_url}/projects/{project_id}/views",
                headers=self._headers(),
            )
            resp.raise_for_status()
            views = resp.json() or []
        for v in views:
            if isinstance(v, dict) and v.get("view_kind") == "kanban":
                return v
        return None

    async def list_project_buckets(self, project_id: int) -> list[dict[str, Any]]:
        view = await self.get_kanban_view(project_id)
        if not view:
            return []
        view_id = int(view["id"])
        done_bucket_id = int(view.get("done_bucket_id") or 0)
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.get(
                f"{self.base_url}/projects/{project_id}/views/{view_id}/buckets",
                headers=self._headers(),
            )
            resp.raise_for_status()
            buckets = resp.json() or []
        return [
            {
                "id": int(b["id"]),
                "title": b.get("title", ""),
                "position": float(b.get("position", 0) or 0),
                "project_view_id": view_id,
                "is_done_bucket": int(b["id"]) == done_bucket_id,
            }
            for b in buckets
        ]

    async def create_project_bucket(self, project_id: int, title: str) -> dict[str, Any]:
        view = await self.get_kanban_view(project_id)
        if not view:
            raise ValueError(f"Project {project_id} has no Kanban view")
        view_id = int(view["id"])
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.put(
                f"{self.base_url}/projects/{project_id}/views/{view_id}/buckets",
                headers=self._headers(),
                json={"title": title},
            )
            resp.raise_for_status()
            b = resp.json()
        return {
            "id": int(b["id"]),
            "title": b.get("title", ""),
            "position": float(b.get("position", 0) or 0),
            "project_view_id": view_id,
            "is_done_bucket": False,
        }

    async def move_task_to_bucket(
        self,
        project_id: int,
        view_id: int,
        bucket_id: int,
        task_id: int,
    ) -> None:
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.post(
                f"{self.base_url}/projects/{project_id}/views/{view_id}/buckets/{bucket_id}/tasks",
                headers=self._headers(),
                json={"task_id": task_id},
            )
            if resp.status_code not in (200, 201, 204):
                resp.raise_for_status()

    async def get_kanban_bucket_map(self, project_id: int) -> dict[str, list[int]]:
        """Return {bucket_id_str: [task_id, ...]} from Vikunja's real Kanban view endpoint."""
        view = await self.get_kanban_view(project_id)
        if not view:
            return {}
        view_id = int(view["id"])
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.get(
                f"{self.base_url}/projects/{project_id}/views/{view_id}/tasks",
                headers=self._headers(),
                params={"per_page": 200},
            )
            resp.raise_for_status()
            buckets = resp.json() or []
        result: dict[str, list[int]] = {}
        if isinstance(buckets, list):
            for b in buckets:
                if not isinstance(b, dict) or not b.get("id"):
                    continue
                b_tasks = b.get("tasks") or []
                result[str(int(b["id"]))] = [
                    int(t["id"]) for t in b_tasks if isinstance(t, dict) and t.get("id")
                ]
        return result

    # ------------------------------------------------------------------
    # Labels
    # ------------------------------------------------------------------
    async def list_labels(self) -> list[dict[str, Any]]:
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.get(f"{self.base_url}/labels", headers=self._headers())
            resp.raise_for_status()
            items = resp.json() or []
        return [_map_label(lbl) for lbl in items if isinstance(lbl, dict) and lbl.get("id")]

    async def create_label(self, title: str, hex_color: str = "#5B8DEF") -> dict[str, Any]:
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.put(
                f"{self.base_url}/labels",
                headers=self._headers(),
                json={"title": title, "hex_color": hex_color.lstrip("#")},
            )
            resp.raise_for_status()
            return _map_label(resp.json())

    async def update_label(
        self,
        label_id: int,
        *,
        title: str | None = None,
        hex_color: str | None = None,
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {}
        if title is not None:
            payload["title"] = title
        if hex_color is not None:
            payload["hex_color"] = hex_color.lstrip("#")
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.post(
                f"{self.base_url}/labels/{label_id}",
                headers=self._headers(),
                json=payload,
            )
            resp.raise_for_status()
            return _map_label(resp.json())

    async def delete_label(self, label_id: int) -> bool:
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.delete(
                f"{self.base_url}/labels/{label_id}",
                headers=self._headers(),
            )
            if resp.status_code == 404:
                return False
            resp.raise_for_status()
            return True

    async def attach_label(self, task_id: int, label_id: int) -> None:
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.put(
                f"{self.base_url}/tasks/{task_id}/labels",
                headers=self._headers(),
                json={"label_id": label_id},
            )
            if resp.status_code not in (200, 201, 204):
                resp.raise_for_status()

    async def detach_label(self, task_id: int, label_id: int) -> None:
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.delete(
                f"{self.base_url}/tasks/{task_id}/labels/{label_id}",
                headers=self._headers(),
            )
            if resp.status_code not in (200, 204, 404):
                resp.raise_for_status()

    # ------------------------------------------------------------------
    # Tasks & Subtasks
    # ------------------------------------------------------------------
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
        hex_color: str | None = None,
        priority: int | None = None,
        is_favorite: bool | None = None,
        repeat_after: int | None = None,
        repeat_mode: int | None = None,
        labels: list[str] | None = None,
        label_ids: list[int] | None = None,
    ) -> dict[str, Any]:
        pid = project_id if project_id is not None else await self.get_default_project_id()
        payload: dict[str, Any] = {"title": title}
        if description is not None:
            payload["description"] = description
        if due_date is not None:
            payload["due_date"] = _format_due_for_vikunja(due_date)
        if hex_color is not None:
            payload["hex_color"] = hex_color.lstrip("#")
        if priority is not None:
            payload["priority"] = priority
        if is_favorite is not None:
            payload["is_favorite"] = is_favorite
        if repeat_after is not None:
            payload["repeat_after"] = repeat_after
        if repeat_mode is not None:
            payload["repeat_mode"] = repeat_mode

        # Vikunja v1 API uses PUT to CREATE
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.put(
                f"{self.base_url}/projects/{pid}/tasks",
                headers=self._headers(),
                json=payload,
            )
            resp.raise_for_status()
            created = _map_task(resp.json())

        if label_ids:
            for lid in label_ids:
                await self.attach_label(created["id"], lid)
        if labels:
            for lbl in labels:
                await self._attach_label_by_name(created["id"], lbl)
        if labels or label_ids:
            refetched = await self.get_task(created["id"])
            if refetched:
                return refetched
        return created

    async def create_subtask(self, parent_task_id: int, title: str) -> dict[str, Any]:
        parent = await self.get_task(parent_task_id)
        if not parent:
            raise FileNotFoundError(f"Parent task {parent_task_id} not found")
        # Auto-inherit parent's project, color, and due date (all overridable afterwards)
        child = await self.create_task(
            title=title,
            project_id=parent["project_id"],
            hex_color=parent.get("hex_color"),
            due_date=parent.get("due_date"),
        )
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.put(
                f"{self.base_url}/tasks/{parent_task_id}/relations",
                headers=self._headers(),
                json={"other_task_id": child["id"], "relation_kind": "subtask"},
            )
            resp.raise_for_status()
        return {
            "id": child["id"],
            "title": child["title"],
            "done": child["done"],
            "project_id": child["project_id"],
        }

    async def _attach_label_by_name(self, task_id: int, label_name: str) -> None:
        name = label_name.strip()
        if not name:
            return
        existing = await self.list_labels()
        label_id = None
        for lbl in existing:
            if lbl["title"].lower() == name.lower():
                label_id = lbl["id"]
                break
        if label_id is None:
            created = await self.create_label(name)
            label_id = created["id"]
        await self.attach_label(task_id, label_id)

    async def update_task(
        self,
        task_id: int,
        *,
        title: str | None = None,
        description: str | None = None,
        due_date: str | None = None,
        hex_color: str | None = None,
        priority: int | None = None,
        done: bool | None = None,
        project_id: int | None = None,
        is_favorite: bool | None = None,
        repeat_after: int | None = None,
        repeat_mode: int | None = None,
        bucket_id: int | None = None,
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
        if hex_color is not None:
            payload["hex_color"] = hex_color.lstrip("#")
        if priority is not None:
            payload["priority"] = priority
        if done is not None:
            payload["done"] = done
        if project_id is not None:
            payload["project_id"] = project_id
        if is_favorite is not None:
            payload["is_favorite"] = is_favorite
        if repeat_after is not None:
            payload["repeat_after"] = repeat_after
        if repeat_mode is not None:
            payload["repeat_mode"] = repeat_mode
        if bucket_id is not None:
            payload["bucket_id"] = bucket_id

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
