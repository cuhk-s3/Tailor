"""Discover and load compiler operations without importing their dependencies."""

from importlib import import_module
import pkgutil

from ._base import Op


def available():
    """List operation modules; names starting with an underscore are private."""
    return sorted(module.name for module in pkgutil.iter_modules(__path__)
                  if not module.name.startswith("_"))


def load(name):
    """Load a module's operation definition on demand."""
    if name not in available():
        raise ValueError(f"unknown operation: {name!r}")
    operation = getattr(import_module(f"{__name__}.{name}"), "OP", None)
    if not isinstance(operation, Op):
        raise TypeError(f"operation {name!r} must export an Op instance as OP")
    return operation
