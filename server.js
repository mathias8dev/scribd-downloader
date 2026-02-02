const express = require('express');
const cors = require('cors');
const puppeteer = require('puppeteer');
const fs = require('fs').promises;
const path = require('path');
const { v4: uuidv4 } = require('uuid');

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static('public'));

const DOWNLOADS_DIR = path.join(__dirname, 'downloads');
fs.mkdir(DOWNLOADS_DIR, { recursive: true }).catch(() => {});

const downloads = new Map();

function extractDocumentId(url) {
    const match = url.match(/scribd\.com\/(?:document|doc|read|book|presentation|embeds)\/(\d+)/);
    return match ? match[1] : null;
}

function sanitizeFilename(filename) {
    return filename.replace(/[<>:"/\\|?*]/g, '_').slice(0, 200).trim();
}

const delay = ms => new Promise(r => setTimeout(r, ms));

// Télécharger le document via l'URL embed
async function downloadViaEmbed(docId, progressCallback) {
    const embedUrl = `https://www.scribd.com/embeds/${docId}/content`;

    console.log(`\n=== Téléchargement document ${docId} ===`);
    console.log(`URL: ${embedUrl}`);

    const browser = await puppeteer.launch({
        headless: true,
        args: [
            '--no-sandbox',
            '--disable-setuid-sandbox',
            '--disable-dev-shm-usage',
            '--disable-gpu'
        ]
    });

    try {
        const page = await browser.newPage();

        // Viewport large pour bien capturer le document
        await page.setViewport({ width: 1400, height: 1000, deviceScaleFactor: 1 });
        await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36');

        progressCallback('Chargement du document...');

        await page.goto(embedUrl, {
            waitUntil: 'networkidle0',
            timeout: 60000
        });

        console.log('Page chargée');
        await delay(3000);

        // Fermer le popup cookies et supprimer les banners
        await page.evaluate(() => {
            // Cliquer sur les boutons de cookies
            const btns = document.querySelectorAll('button');
            btns.forEach(btn => {
                const text = btn.textContent.toLowerCase();
                if (text.includes('accept') || text.includes('reject') || text.includes('close')) {
                    btn.click();
                }
            });

            // Supprimer les banners de cookies
            const cookieSelectors = [
                '[aria-label*="Cookie"]', '[class*="cookie"]', '[class*="consent"]',
                '[class*="osano"]', '[id*="cookie"]', '[class*="gdpr"]'
            ];
            cookieSelectors.forEach(sel => {
                document.querySelectorAll(sel).forEach(el => el.remove());
            });
        });

        await delay(1500);

        // Récupérer le titre
        let title = await page.evaluate(() => {
            const el = document.querySelector('.title, h1, .document-title, [class*="title"]');
            return el ? el.textContent.trim() : null;
        }) || `scribd_${docId}`;

        progressCallback(`Document: ${title}`);
        console.log(`Titre: ${title}`);

        // Trouver et scroller vers toutes les pages
        progressCallback('Chargement des pages...');

        const pageCount = await page.evaluate(async () => {
            const delay = ms => new Promise(r => setTimeout(r, ms));

            // Trouver tous les éléments de page
            const pageElements = document.querySelectorAll('[class*="page"], .newpage, [data-page]');

            if (pageElements.length > 0) {
                // Scroller vers chaque page pour forcer le chargement
                for (const pageEl of pageElements) {
                    pageEl.scrollIntoView({ behavior: 'instant', block: 'center' });
                    await delay(600);
                }
            }

            // Scroll progressif pour s'assurer que tout est chargé
            const scrollHeight = document.body.scrollHeight;
            const viewportHeight = window.innerHeight;
            const steps = Math.ceil(scrollHeight / (viewportHeight * 0.7));

            for (let i = 0; i <= steps; i++) {
                window.scrollTo(0, i * viewportHeight * 0.7);
                await delay(400);
            }

            // Revenir en haut
            window.scrollTo(0, 0);
            await delay(500);

            return pageElements.length || Math.ceil(scrollHeight / 1000);
        });

        console.log(`Pages détectées: ${pageCount}`);
        await delay(2000);

        // Préparer la page pour l'impression
        progressCallback('Préparation...');

        await page.evaluate(() => {
            // Sélecteurs à supprimer
            const selectorsToRemove = [
                '[aria-label*="Cookie"]', '[class*="cookie"]', '[class*="consent"]',
                '[class*="banner"]', '.toolbar_top', '.toolbar_bottom', '.toolbar',
                'header', 'footer', 'nav', '.navbar', '[class*="promo"]',
                '[class*="modal"]', '[class*="overlay"]:not(.text_layer)',
                '[class*="popup"]', '.ads', '[class*="download-button"]',
                '[class*="signup"]', '[class*="login"]', '[class*="osano"]',
                '.auto_mobile_view_banner', '.mobile_banner'
            ];

            selectorsToRemove.forEach(selector => {
                try {
                    document.querySelectorAll(selector).forEach(el => el.remove());
                } catch (e) {}
            });

            // Améliorer le layout pour l'impression
            const scroller = document.querySelector('.document_scroller, .outer_page_container');
            if (scroller) {
                scroller.style.overflow = 'visible';
                scroller.style.height = 'auto';
                scroller.style.maxHeight = 'none';
            }

            // Centrer les pages et améliorer le layout
            const style = document.createElement('style');
            style.id = 'print-styles';
            style.textContent = `
                @page {
                    size: A4;
                    margin: 0;
                }

                @media print {
                    body {
                        margin: 0 !important;
                        padding: 0 !important;
                        background: white !important;
                    }

                    .toolbar, .toolbar_top, .toolbar_bottom,
                    header, footer, nav, .navbar,
                    [class*="banner"], [class*="promo"] {
                        display: none !important;
                    }

                    .newpage, [class*="page_container"] {
                        page-break-after: always;
                        page-break-inside: avoid;
                        margin: 0 auto !important;
                        box-shadow: none !important;
                    }

                    .outer_page_container, .document_scroller {
                        overflow: visible !important;
                        height: auto !important;
                    }
                }

                body {
                    background: white !important;
                    margin: 0 !important;
                    padding: 20px !important;
                }

                .outer_page_container, .document_scroller {
                    display: flex !important;
                    flex-direction: column !important;
                    align-items: center !important;
                    gap: 20px !important;
                }

                .newpage, [class*="page_container"] {
                    margin: 0 auto !important;
                    box-shadow: 0 2px 8px rgba(0,0,0,0.1) !important;
                }

                * {
                    -webkit-print-color-adjust: exact !important;
                    print-color-adjust: exact !important;
                }
            `;
            document.head.appendChild(style);
        });

        await delay(1000);

        progressCallback('Génération du PDF...');
        console.log('Génération PDF...');

        // Générer le PDF avec meilleurs paramètres
        const pdfBuffer = await page.pdf({
            format: 'A4',
            printBackground: true,
            preferCSSPageSize: true,
            margin: {
                top: '5mm',
                right: '5mm',
                bottom: '5mm',
                left: '5mm'
            },
            scale: 0.85
        });

        console.log(`PDF généré: ${pdfBuffer.length} bytes`);

        await browser.close();

        return {
            title: sanitizeFilename(title),
            pdfBuffer,
            pageCount
        };

    } catch (error) {
        console.error('Erreur:', error);
        await browser.close();
        throw error;
    }
}

app.post('/api/download', async (req, res) => {
    const { url } = req.body;

    if (!url) {
        return res.status(400).json({ error: 'URL requise' });
    }

    const docId = extractDocumentId(url);
    if (!docId) {
        return res.status(400).json({ error: 'URL Scribd invalide' });
    }

    const downloadId = uuidv4();
    downloads.set(downloadId, {
        status: 'processing',
        progress: 'Démarrage...',
        percent: 0
    });

    res.json({ downloadId, message: 'Téléchargement démarré' });

    (async () => {
        try {
            const updateProgress = (msg) => {
                const current = downloads.get(downloadId);
                if (current) {
                    current.progress = msg;
                    if (msg.includes('Chargement du document')) current.percent = 10;
                    else if (msg.includes('Document:')) current.percent = 25;
                    else if (msg.includes('Chargement des')) current.percent = 40;
                    else if (msg.includes('Préparation')) current.percent = 70;
                    else if (msg.includes('Génération')) current.percent = 85;
                }
            };

            const result = await downloadViaEmbed(docId, updateProgress);

            if (!result || !result.pdfBuffer || result.pdfBuffer.length < 1000) {
                downloads.set(downloadId, {
                    status: 'error',
                    error: 'Le PDF généré est vide ou invalide'
                });
                return;
            }

            const filename = `${result.title}.pdf`;
            const filepath = path.join(DOWNLOADS_DIR, `${downloadId}_${filename}`);
            await fs.writeFile(filepath, result.pdfBuffer);

            downloads.set(downloadId, {
                status: 'completed',
                progress: 'Terminé!',
                percent: 100,
                filename,
                filepath,
                fileSize: result.pdfBuffer.length,
                pageCount: result.pageCount
            });

            console.log(`✓ Sauvegardé: ${filename} (${result.pdfBuffer.length} bytes)`);

            setTimeout(async () => {
                try {
                    await fs.unlink(filepath);
                    downloads.delete(downloadId);
                } catch (e) {}
            }, 10 * 60 * 1000);

        } catch (error) {
            console.error('Erreur complète:', error);
            downloads.set(downloadId, {
                status: 'error',
                error: error.message || 'Erreur lors du téléchargement'
            });
        }
    })();
});

app.get('/api/status/:downloadId', (req, res) => {
    const download = downloads.get(req.params.downloadId);
    if (!download) return res.status(404).json({ error: 'Non trouvé' });
    res.json(download);
});

app.get('/api/file/:downloadId', async (req, res) => {
    const download = downloads.get(req.params.downloadId);
    if (!download || download.status !== 'completed') {
        return res.status(404).json({ error: 'Fichier non disponible' });
    }
    res.download(download.filepath, download.filename);
});

const PORT = process.env.PORT || 3001;
app.listen(PORT, () => {
    console.log(`\n  SCRIBD DOWNLOADER sur http://localhost:${PORT}\n`);
});
