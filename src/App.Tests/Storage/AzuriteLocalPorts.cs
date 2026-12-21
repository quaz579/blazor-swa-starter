namespace App.Tests.Storage;

internal static class LocalPorts
{
    private static readonly Dictionary<string, int> FileValues = ReadFileValues();

    internal static int Get(string name, int fallback)
    {
        var environmentValue = Environment.GetEnvironmentVariable(name);
        if (int.TryParse(environmentValue, out var environmentPort) && environmentPort is > 0 and <= 65535)
            return environmentPort;

        return FileValues.GetValueOrDefault(name, fallback);
    }

    private static Dictionary<string, int> ReadFileValues()
    {
        var directory = new DirectoryInfo(AppContext.BaseDirectory);
        while (directory is not null)
        {
            var path = Path.Combine(directory.FullName, "scripts", "ports.env");
            if (File.Exists(path))
            {
                return File.ReadLines(path)
                    .Select(line => line.Split('=', 2))
                    .Where(parts => parts.Length == 2 && int.TryParse(parts[1], out _))
                    .ToDictionary(parts => parts[0], parts => int.Parse(parts[1]));
            }

            directory = directory.Parent;
        }

        return [];
    }
}

internal static class AzuriteConnectionString
{
    private const string AccountKey = "Eby8vdM02xNOcqFlqUwJPLlmEtlCDXJ1OUzFT50uSRZ6IFsuFq2UVErCz4I6tq/K1SZFPTOtr/KBHBeksoGMGw==";

    internal static int BlobPort => LocalPorts.Get("AZURITE_BLOB_PORT", 10000);
    internal static int QueuePort => LocalPorts.Get("AZURITE_QUEUE_PORT", 10001);
    internal static int TablePort => LocalPorts.Get("AZURITE_TABLE_PORT", 10002);

    internal static string Value =>
        $"DefaultEndpointsProtocol=http;AccountName=devstoreaccount1;AccountKey={AccountKey};" +
        $"BlobEndpoint=http://127.0.0.1:{BlobPort}/devstoreaccount1;" +
        $"QueueEndpoint=http://127.0.0.1:{QueuePort}/devstoreaccount1;" +
        $"TableEndpoint=http://127.0.0.1:{TablePort}/devstoreaccount1;";
}
