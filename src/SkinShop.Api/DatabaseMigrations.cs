using System.Security.Cryptography;
using Npgsql;

public static class DatabaseMigrations
{
    public static async Task ApplyAsync(NpgsqlDataSource source, string directory)
    {
        var files = Directory.GetFiles(directory, "*.sql").Order(StringComparer.Ordinal).ToArray();
        if (files.Length != 2) throw new InvalidOperationException("The runtime migration manifest requires exactly two reviewed files.");
        await using var connection = await source.OpenConnectionAsync();
        await using var transaction = await connection.BeginTransactionAsync();
        await using (var setup = new NpgsqlCommand("SELECT pg_advisory_xact_lock(836491927); CREATE TABLE IF NOT EXISTS shop_schema_migrations(version text PRIMARY KEY,checksum text NOT NULL,applied_at timestamptz NOT NULL DEFAULT now());", connection, transaction))
            await setup.ExecuteNonQueryAsync();
        foreach (var file in files)
        {
            var version = Path.GetFileName(file);
            if (!version.StartsWith("002_", StringComparison.Ordinal) && !version.StartsWith("003_", StringComparison.Ordinal))
                throw new InvalidOperationException("Unreviewed runtime migration. Update the explicit migration manifest.");
            var content = (await File.ReadAllTextAsync(file)).Replace("\r\n", "\n"); var checksum = Convert.ToHexStringLower(SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(content)));
            await using var lookup = new NpgsqlCommand("SELECT checksum FROM shop_schema_migrations WHERE version=@version", connection, transaction);
            lookup.Parameters.AddWithValue("version", version);
            if (await lookup.ExecuteScalarAsync() is string existing)
            {
                if (existing != checksum) throw new InvalidOperationException("An applied migration was modified. Add a new reviewed migration instead.");
                continue;
            }
            await using var migration = new NpgsqlCommand(content, connection, transaction);
            await migration.ExecuteNonQueryAsync();
            await using var record = new NpgsqlCommand("INSERT INTO shop_schema_migrations(version,checksum) VALUES(@version,@checksum)", connection, transaction);
            record.Parameters.AddWithValue("version", version); record.Parameters.AddWithValue("checksum", checksum); await record.ExecuteNonQueryAsync();
        }
        await transaction.CommitAsync();
    }
    public static async Task VerifyAsync(NpgsqlDataSource source, string directory)
    {
        await using var command = source.CreateCommand("SELECT count(*) FROM shop_schema_migrations WHERE version IN ('002_admin_runtime.sql','003_account_mail_leases.sql')");
        if (Convert.ToInt64(await command.ExecuteScalarAsync()) != 2) throw new InvalidOperationException("Run the controlled database migration job before starting this release.");
        foreach (var version in new[] { "002_admin_runtime.sql", "003_account_mail_leases.sql" })
        {
            var canonical = (await File.ReadAllTextAsync(Path.Combine(directory, version))).Replace("\r\n", "\n");
            var checksum = Convert.ToHexStringLower(SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(canonical)));
            await using var lookup = source.CreateCommand("SELECT checksum FROM shop_schema_migrations WHERE version=@version");
            lookup.Parameters.AddWithValue("version", version);
            if ((string?)await lookup.ExecuteScalarAsync() != checksum) throw new InvalidOperationException("The deployed migration checksum does not match the applied database release.");
        }
    }
}
