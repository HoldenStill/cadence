"""Unit tests for task subtask reparenting and cycle validation."""

from __future__ import annotations

import pytest

from cadence.routers.tasks import validate_reparent


def _tree():
    return {
        1: {"id": 1, "title": "Set up drumkit", "parent_task_id": None},
        2: {"id": 2, "title": "Add drumset sounds to edrums", "parent_task_id": None},
        3: {"id": 3, "title": "Download kit samples", "parent_task_id": 2},
        4: {"id": 4, "title": "Map MIDI hi-hat", "parent_task_id": 3},
    }


def test_nest_top_level_task_under_other_task():
    validate_reparent(_tree(), 2, 1)


def test_promote_subtask_to_top_level():
    validate_reparent(_tree(), 3, None)


def test_reject_self_parenting():
    with pytest.raises(ValueError, match="itself"):
        validate_reparent(_tree(), 1, 1)


def test_reject_direct_cycle():
    with pytest.raises(ValueError, match="own subtasks"):
        validate_reparent(_tree(), 2, 3)


def test_reject_deep_cycle():
    with pytest.raises(ValueError, match="own subtasks"):
        validate_reparent(_tree(), 2, 4)


def test_reject_missing_child():
    with pytest.raises(LookupError, match="Task 999"):
        validate_reparent(_tree(), 999, 1)


def test_reject_missing_parent():
    with pytest.raises(LookupError, match="Parent task 999"):
        validate_reparent(_tree(), 2, 999)
