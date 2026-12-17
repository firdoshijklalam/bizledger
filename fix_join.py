with open('src/app/api/data-export/route.ts', 'r') as f:
    content = f.read()

# The file has: .join('\n\\n')  -- literal newline then backslash-n
# Should be: .join('\r\n')
old = ".join('\n\\n')"
new = ".join('\r\n')"

if old in content:
    content = content.replace(old, new)
    with open('src/app/api/data-export/route.ts', 'w') as f:
        f.write(content)
    print('Replaced successfully')
else:
    print('Pattern not found')