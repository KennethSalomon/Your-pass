const fs = require('fs');
const path = require('path');

const files = fs.readdirSync(__dirname).filter(f => f.endsWith('.html') && f !== 'scanner.html');

for(let file of files) {
    let content = fs.readFileSync(file, 'utf8');

    // Remove <nav class="navbar"> ... </nav>
    content = content.replace(/<nav class="navbar"[\s\S]*?<\/nav>/, '');

    // Remove <footer class="footer"> ... </footer>
    content = content.replace(/<footer class="footer">[\s\S]*?<\/footer>/, '');

    // Add script layout.js before </body> if not present
    if (!content.includes('layout.js')) {
        content = content.replace('</body>', '  <script type="module" src="layout.js"></script>\n</body>');
    }

    fs.writeFileSync(file, content, 'utf8');
    console.log(`Processed ${file}`);
}
