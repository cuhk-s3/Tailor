#include "cJSON.h"
#include <stdio.h>
#include <stdlib.h>

int main(int argc, char** argv) {
  if (argc != 3 || atoi(argv[2]) <= 0) return 1;
  FILE* file = fopen(argv[1], "rb");
  if (!file || fseek(file, 0, SEEK_END)) return 1;
  long size = ftell(file);
  if (size <= 0) return 1;
  rewind(file);
  char* data = malloc(size + 1);
  if (!data || fread(data, 1, size, file) != (size_t)size) return 1;
  fclose(file);
  data[size] = 0;
  for (int i = 0; i < atoi(argv[2]); ++i) {
    cJSON* tree = cJSON_ParseWithOpts(data, NULL, 1);
    if (!tree) return 1;
    cJSON_Delete(tree);
  }
  free(data);
  return 0;
}
