# Where this user's own folders are (Videos, Desktop, Pictures, Documents, Downloads) - they can be moved elsewhere, to
# another drive. One line of JSON, in UTF-8 (the names may be Chinese). Used by lib/locate.js through server.js.
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$p = @()
foreach ($n in 'MyVideos', 'Desktop', 'MyPictures', 'MyDocuments') { try { $p += [Environment]::GetFolderPath($n) } catch {} }
try { $p += (New-Object -ComObject Shell.Application).NameSpace('shell:Downloads').Self.Path } catch {}
ConvertTo-Json -Compress -InputObject @($p | Where-Object { $_ })
