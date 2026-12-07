CREATE TABLE user_profiles (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE RESTRICT,
  display_name TEXT NOT NULL
    CHECK (length(display_name) BETWEEN 2 AND 32),
  palette_json TEXT NOT NULL
    CHECK (
      json_valid(palette_json)
      AND json_type(palette_json) = 'array'
      AND json_array_length(palette_json) = 3
      AND json_type(palette_json, '$[0]') = 'text'
      AND json_type(palette_json, '$[1]') = 'text'
      AND json_type(palette_json, '$[2]') = 'text'
    ),
  updated_at INTEGER NOT NULL
);
