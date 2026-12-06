# Read mandatory integrity labels without modifying Windows permissions.
if (-not ('AidyDesktopDevIntegrity' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Security.Principal;

public static class AidyDesktopDevIntegrity {
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode)]
    static extern uint GetNamedSecurityInfoW(string name, int kind, uint information,
        out IntPtr owner, out IntPtr group, out IntPtr dacl, out IntPtr sacl, out IntPtr descriptor);
    [DllImport("advapi32.dll")] static extern bool GetAce(IntPtr acl, uint index, out IntPtr ace);
    [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr memory);
    [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool GetTokenInformation(IntPtr token, int kind, IntPtr buffer, int size, out int needed);

    static int Level(IntPtr sid) {
        string value = new SecurityIdentifier(sid).Value;
        return int.Parse(value.Substring(value.LastIndexOf('-') + 1));
    }

    public static int FileLevel(string path) {
        IntPtr owner, group, dacl, sacl, descriptor;
        uint error = GetNamedSecurityInfoW(path, 1, 0x10, out owner, out group, out dacl, out sacl, out descriptor);
        if (error != 0) throw new Win32Exception((int)error);
        try {
            if (sacl == IntPtr.Zero) return 8192;
            int count = (ushort)Marshal.ReadInt16(sacl, 4);
            for (uint index = 0; index < count; index++) {
                IntPtr ace;
                if (GetAce(sacl, index, out ace) && Marshal.ReadByte(ace) == 0x11)
                    return Level(IntPtr.Add(ace, 8));
            }
            return 8192;
        } finally { LocalFree(descriptor); }
    }

    public static int ProcessLevel() {
        IntPtr token;
        if (!OpenProcessToken(GetCurrentProcess(), 8, out token)) throw new Win32Exception();
        try {
            int size;
            GetTokenInformation(token, 25, IntPtr.Zero, 0, out size);
            IntPtr buffer = Marshal.AllocHGlobal(size);
            try {
                if (!GetTokenInformation(token, 25, buffer, size, out size)) throw new Win32Exception();
                return Level(Marshal.ReadIntPtr(buffer));
            } finally { Marshal.FreeHGlobal(buffer); }
        } finally { CloseHandle(token); }
    }
}
'@
}

function Assert-DesktopDevIntegrity {
    param([Parameter(Mandatory = $true)][string]$TargetDirectory)

    if ([AidyDesktopDevIntegrity]::ProcessLevel() -lt 8192) {
        throw 'Development was launched from a low-integrity process. Double-click the start shortcut from File Explorer.'
    }
    $pathsToCheck = @($TargetDirectory)
    foreach ($configuration in @('debug', 'release')) {
        $executable = Join-Path $TargetDirectory "$configuration\ai-director.exe"
        if (Test-Path -LiteralPath $executable) { $pathsToCheck += $executable }
        $configurationDirectory = Join-Path $TargetDirectory $configuration
        if (Test-Path -LiteralPath $configurationDirectory) { $pathsToCheck += $configurationDirectory }
    }
    foreach ($pathToCheck in $pathsToCheck) {
        if ([AidyDesktopDevIntegrity]::FileLevel($pathToCheck) -lt 8192) {
            throw "Development build path has a low-integrity label: $pathToCheck. Set AIDY_DEV_BUILD_ROOT to a normal writable directory and retry. No Windows permissions were changed."
        }
    }
}
