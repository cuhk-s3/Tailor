"""Operation metadata and typed inputs, independent of compiler tools."""

from dataclasses import MISSING, dataclass, fields
from typing import Callable


@dataclass(frozen=True)
class Op:
    description: str
    inputs: type
    handler: Callable

    def run(self, **parameters):
        return self.handler(self.inputs(**parameters))

    def describe(self):
        parameters = {}
        for field in fields(self.inputs):
            info = {"type": getattr(field.type, "__name__", str(field.type)),
                    "description": field.metadata.get("description", ""),
                    "required": field.default is MISSING and field.default_factory is MISSING}
            if field.default is not MISSING:
                info["default"] = field.default
            parameters[field.name] = info
        return {"description": self.description, "inputs": parameters}
