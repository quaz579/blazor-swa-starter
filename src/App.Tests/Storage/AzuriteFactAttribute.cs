using System.Net.Sockets;

namespace App.Tests.Storage;

/// <summary>
/// A <see cref="FactAttribute"/> that skips (rather than fails) when Azurite is not reachable
/// on the configured Azurite blob port — CI starts Azurite before running the suite, a bare local
/// <c>dotnet test</c> may not.
/// </summary>
public sealed class AzuriteFactAttribute : FactAttribute
{
    public AzuriteFactAttribute()
    {
        if (!IsAzuriteReachable())
        {
            Skip = $"Azurite is not reachable on 127.0.0.1:{LocalPorts.Get("AZURITE_BLOB_PORT", 10000)} (start it with `npx azurite`) — skipping.";
        }
    }

    private static bool IsAzuriteReachable()
    {
        try
        {
            using var client = new TcpClient();
            client.Connect(System.Net.IPAddress.Loopback, LocalPorts.Get("AZURITE_BLOB_PORT", 10000));
            return true;
        }
        catch
        {
            return false;
        }
    }
}
