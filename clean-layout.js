import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const files = fs.readdirSync(__dirname).filter(f => f.endsWith('.html') && f !== 'scanner.html');

for(let file of files) {
    let content = fs.readFileSync(file, 'utf8');

    // Remove <nav class="navbar"> ... </nav>
    // Using a more robust regex to handle attributes and classes
    content = content.replace(/<nav[^>]*class="navbar"[^>]*>[\s\S]*?<\/nav>/, '');
    
    // Also remove the mobile-nav if present
    content = content.replace(/<div[^>]*id="mobile-nav"[^>]*>[\s\S]*?<\/div>/, '');

    // Remove <footer class="footer"> ... </footer>
    content = content.replace(/<footer[^>]*class="footer"[^>]*>[\s\S]*?<\/footer>/, '');

    // Add script layout.js before </body> if not present
    if (!content.includes('layout.js')) {
        content = content.replace('</body>', '  <script type="module" src="layout.js"></script>\n</body>');
    }

    fs.writeFileSync(file, content, 'utf8');
    console.log(`Processed ${file}`);
}
