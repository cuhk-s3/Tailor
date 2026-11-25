"""Evaluate arbitrary projects independently of Codex and compiler operations."""

from .config import Config, load_config
from .engine import evaluate

__all__ = ["Config", "load_config", "evaluate"]
