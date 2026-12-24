#include "simdjson.h"
#include <cstdlib>

int main(int argc, char** argv) {
  if (argc != 3 || std::atoi(argv[2]) <= 0) return 1;
  auto data = simdjson::padded_string::load(argv[1]).value();
  simdjson::dom::parser parser;
  for (int i = 0; i < std::atoi(argv[2]); ++i)
    if (parser.parse(data).error()) return 1;
  return 0;
}
