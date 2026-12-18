pub fn sql_migrations() -> Vec<tauri_plugin_sql::Migration> {
                    vec![
                        // Migration 1: Create preferences table
                        tauri_plugin_sql::Migration {
                            version: 1,
                            description: "create_preferences_table",
                            sql: "CREATE TABLE IF NOT EXISTS preferences (
                                id INTEGER PRIMARY KEY AUTOINCREMENT,
                                key TEXT NOT NULL UNIQUE,
                                value TEXT NOT NULL,
                                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
                            )",
                            kind: tauri_plugin_sql::MigrationKind::Up,
                        },
                        // Migration 2: Create recent_files table
                        tauri_plugin_sql::Migration {
                            version: 2,
                            description: "create_recent_files_table",
                            sql: "CREATE TABLE IF NOT EXISTS recent_files (
                                id INTEGER PRIMARY KEY AUTOINCREMENT,
                                file_path TEXT NOT NULL UNIQUE,
                                opened_at DATETIME DEFAULT CURRENT_TIMESTAMP
                            )",
                            kind: tauri_plugin_sql::MigrationKind::Up,
                        },
                        // Migration 3: Create compilation_history table
                        tauri_plugin_sql::Migration {
                            version: 3,
                            description: "create_compilation_history_table",
                            sql: "CREATE TABLE IF NOT EXISTS compilation_history (
                                id INTEGER PRIMARY KEY AUTOINCREMENT,
                                sketch_path TEXT NOT NULL,
                                fqbn TEXT NOT NULL,
                                success BOOLEAN NOT NULL,
                                output TEXT,
                                error TEXT,
                                compiled_at DATETIME DEFAULT CURRENT_TIMESTAMP
                            )",
                            kind: tauri_plugin_sql::MigrationKind::Up,
                        },
                        // Migration 4: Create ai_chat_history table
                        tauri_plugin_sql::Migration {
                            version: 4,
                            description: "create_ai_chat_history_table",
                            sql: "CREATE TABLE IF NOT EXISTS ai_chat_history (
                                id INTEGER PRIMARY KEY AUTOINCREMENT,
                                question TEXT NOT NULL,
                                answer TEXT NOT NULL,
                                context TEXT,
                                created_at DATETIME DEFAULT CURRENT_TIMESTAMP
                            )",
                            kind: tauri_plugin_sql::MigrationKind::Up,
                        },
                        // Migration 5: Create project_snapshots table (Custom VCS)
                        tauri_plugin_sql::Migration {
                            version: 5,
                            description: "create_project_snapshots_table",
                            sql: "CREATE TABLE IF NOT EXISTS project_snapshots (
                                id INTEGER PRIMARY KEY AUTOINCREMENT,
                                project_path TEXT NOT NULL,
                                snapshot_path TEXT NOT NULL,
                                message TEXT,
                                created_at DATETIME DEFAULT CURRENT_TIMESTAMP
                            )",
                            kind: tauri_plugin_sql::MigrationKind::Up,
                        },
                    ]
}
