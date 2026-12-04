# ChronoMark — context log for the next session

Πού τρέχει τι
------------
- Ο κώδικας ζει στο VPS: `ssh server` → `/root/chronomark`, branch `work/summary-timestamps`.
- Το τοπικό clone στα Windows (`C:\Users\xrisa\Desktop\chronomark`) είναι μεταφορά/στάδιο, όχι πηγή αλήθειας. Κάθε αλλαγή γίνεται πάνω στο VPS και ανεβαίνει με push από τα Windows.
- Live: https://chronomark.0digital.xyz (Caddy → frontend nginx, `/api/*` → backend).
- Docker compose project `chronomark`: `backend`, `frontend`, `worker` ×2, `warp`.
- `main` είναι protected. Κάθε δουλειά πάει σε branch + PR.

Κατάσταση repo
--------------
- `origin/main` = `0ad9274`. Το `work/summary-timestamps` έχει τώρα πάνω από αυτό:
  - `40da575` lectures arrive in parts + screen read by API
  - `178818a` drop a stray copy of r2_service
  - `3802552` a question no longer rebuilds the video it is about
  - `427f4dc` the frame is read twice, and the answer quotes it (μαζί: direct upload
    browser → R2 με presigned parts, που ήταν deployed αλλά ακόμα uncommitted)
  - `8598356` / `409f364` / `1f15898` / `516c1e9` / `99eb9b4` summary: χρονολογική
    περιήγηση, block από το record, `_wait_for_screen`
  - `12ee41a` summary: ο χρόνος μέσα στο κείμενο, το block κάτω από την εξήγηση
  - `bfc5f7f` screen: τα frames κόβονται εδώ όταν το edge αρνηθεί μεγάλο βίντεο
- VPS working tree καθαρό μετά το τελευταίο commit, images rebuilt (backend == repo).

Deploy
------
```
cd /root/chronomark
docker compose build backend && docker compose up -d --force-recreate --no-deps backend
docker compose up -d --scale worker=2 --force-recreate --no-deps worker
```
Το `docker cp` + `docker restart` δουλεύει για γρήγορη επανάληψη (τα containers δεν
κάνουν mount τον κώδικα), αλλά μετά θέλει `build` ώστε το image και το repo να
συμφωνούν.

Τι έγινε σε αυτή τη συνεδρία (υβριδικό OCR στα frames)
-----------------------------------------------------
1. `backend/frame_index.py: ocr(image_bytes)` — Document AI (`DOCUMENT_AI_PROCESSOR_ID`,
   ίδιος processor με τα PDF), ένα frame ανά κλήση, 1.0-1.7s, ελληνικό κείμενο και
   κώδικας κατά λέξη. Κόβει OCR με λιγότερα από 8 αλφαριθμητικά (μισοσβησμένα frames
   γύριζαν «0», «1000»).
2. `backend/gemini_video.py: read_frames` — δύο περάσματα ανά frame: Gemini περιγράφει
   (thinkingBudget 0, ~4.5s), Document AI διαβάζει κατά λέξη. Ένα segment:
   `[mm:ss] Οθόνη: <περιγραφή>` + γραμμή `Shown: <ocr>`.
3. Dedupe: hash του κειμένου + ομοιότητα ≥ 0.85, ώστε το ίδιο slide να επεκτείνει το
   `end` και να μη γράφει νέο segment. Σε αυτό το βίντεο: 23 frames → **7** segments
   (πριν: 23 σχεδόν πανομοιότυπα).
4. `main.py _ask_impl`: δεύτερο `search_text(kind="screen", limit=4)` και τα hits μπαίνουν
   μπροστά από τα transcript chunks στο context. Τα screen segments φέρουν `kind="screen"`
   στο payload (νέο index στο Qdrant).
5. Citation filter: pills μόνο από segments < 60s. Τα screen segments εξαιρούνται, γιατί
   το span τους είναι «πόσο έμεινε η διαφάνεια», όχι συμπιεσμένο πεντάλεπτο. Τα digests
   των 5 λεπτών κόβονται. Επίσης μια αναφορά μέσα στο span ενός screen segment είναι
   δεκτή ως σωστή στιγμή.
6. `llama.py`: όταν το context περιέχει screen υλικό, υποχρεωτικό «τι έδειχνε», κώδικας
   κατά λέξη από το `Shown:`, βήμα-βήμα εξήγηση, χωρίς συμπλήρωση κομμένων γραμμών.
7. **Summary = χρονολογική αφήγηση όλου του βίντεο, με τα παραδείγματα σε block κώδικα.**
   Η σύνοψη δεν είναι θεματικό δοκίμιο: είναι περιήγηση με τη σειρά του βίντεο, μια
   ενότητα ανά κομμάτι, τα λόγια κάθε κομματιού, και **κάθε παράδειγμα που δείχνει ο
   ομιλητής στη θέση του**.
   - **Ο χρόνος μπαίνει μόνο μέσα στο κείμενο**, στο τέλος της παραγράφου που εξηγεί το
     κομμάτι (ίδια σύμβαση με κάθε άλλη απάντηση, `0:28`). Η επικεφαλίδα είναι σκέτο
     όνομα (`### Η print ως συνάρτηση`) — ο χρόνος στην επικεφαλίδα **και** στην
     παράγραφο έλεγε το ίδιο πράγμα δύο φορές.
   - **Το block δεν έχει δικό του τίτλο/λεζάντα.** Ούτε στιγμή, ούτε «παράδειγμα»:
     μόνο το fence, αμέσως κάτω από την πρόταση που το εξηγεί.
   - `_examples_from_material` + `_clean_example_rows`: ντετερμινιστικά από τα segments,
     χωρίς σκουπίδια (μη ισορροπημένα εισαγωγικά, αποσπάσματα, διπλότυπα).
   - Το μοντέλο **δεν γράφει κώδικα**: γράφει μια πρόταση και `[[example:N]]` στην αμέσως
     επόμενη γραμμή· αν υποσχεθεί block («…ως εξής:») πρέπει να ακολουθεί το marker.
   - `_insert_examples`: αντικαθιστά το marker· **αντικαθιστά κάθε fenced block που έγραψε
     το μοντέλο** με το σωστό από το record (το ξαναγράφει από μνήμης:
     `print("Hello World")` χωρίς `!`), και ό,τι δεν έχει marker το βάζει μετά την
     παράγραφο που έχει φτάσει το δευτερόλεπτό του (`_sections` /
     `_paragraph_for_moment`), αλλιώς με λέξεις, αλλιώς στο τέλος χωρίς επικεφαλίδα.
   - `_wait_for_screen`: όταν πατάς Summarize αμέσως μετά το ανέβασμα, το ask περιμένει
     (μέχρι 90s) το screen pass. Το flag (`screen_state`) το γράφει ο worker στο
     `documents/videos/<id>.json` μέσω `video_registry.note()`.
   **Παγίδα (κόστισε ώρα):** το γρήγορο deploy αντέγραφε μόνο έξι αρχεία· το
   `services/video_registry.py` έμεινε παλιό στους workers, το `note()` δεν υπήρχε, το
   thread πέθαινε με `AttributeError` και **η οθόνη δεν διαβαζόταν καθόλου** (0 examples,
   σύνοψη χωρίς κώδικα). Το `probes/fast_deploy.sh` πλέον αντιγράφει **όλα** τα
   `backend/**/*.py` που ξέρει το git.

Το edge αρνείται βίντεο πάνω από 10 λεπτά (η διόρθωση)
-----------------------------------------------------
Ένα 13λεπτο YouTube μάθημα έβγαλε σύνοψη **χωρίς κανένα block κώδικα**: το screen pass
«τελείωνε» σε 8s με 0 segments. Ο λόγος στα logs του backend:

```
[Frames] 555.0s: HTTP 400   (× 54)
body: MEDIA_TRANSFORMATION_ERROR 9401: Input media must be less than 10m
```

Τα Cloudflare Media Transformations δεν δέχονται μέσο μεγαλύτερο από 10 λεπτά, δηλαδή
κανένα μάθημα. Η λύση (δεν είναι μόνο για το YouTube: κάθε ανέβασμα > 10 λεπτών είχε το
ίδιο πρόβλημα):

- `frame_index.sample_local()`: **ένα** πέρασμα ffmpeg πάνω στο presigned object γράφει
  το timeline (`fps=1/step`, `scale=1600`), τα JPEG διαβάζονται στη μνήμη και σβήνονται.
  Ένα seek ανά frame θα ξανακατέβαζε το αρχείο κάθε φορά.
- `_index_frames`: edge μόνο αν `duration <= FRAME_EDGE_MAX_SECONDS` (600s)· αν δεν
  επιστρέψει τίποτα, τοπική κοπή. Το `_start_screen_pass` τρέχει πλέον και όταν υπάρχει
  μόνο ffmpeg (`frame_index.local_ready()`).
- `timeline()`: όταν τα δείγματα ξεπερνούν τα `MAX_FRAMES` (60) το βήμα απλώνεται σε όλο
  το βίντεο. Πριν, μια ώρα διάλεξη διαβαζόταν μόνο στα πρώτα 15 λεπτά.
- `FRAME_OCR_MAX_CHARS` 1800 → **2600**: μια διαφάνεια βάζει τα παραδείγματα σε δεξιά
  στήλη, δηλαδή στο **τέλος** του κειμένου, και το cap έκοβε τον κώδικα κρατώντας τη
  λίστα με τις έννοιες.
- `_with_assignment`: block που είναι μόνο `print(number)` παίρνει μπροστά την εκχώρηση
  που είχε το ίδιο frame. Το OCR τη διαβάζει σπασμένη: `number` / `= 5` (και μερικές
  φορές με το `= 5` **πριν** από το όνομα), γι' αυτό υπάρχει και κανόνας για «κουτί
  μεταβλητής».
- `_merge_adjacent_blocks`: δύο fences με κενό ανάμεσα γίνονται ένα. Το μοντέλο βάζει ένα
  marker ανά snippet και η οθόνη είχε δύο, οπότε ο αναγνώστης έβλεπε δύο κουτιά χωρίς
  πρόταση ανάμεσα.
- `_wait_for_screen` 90s → **180s**: η τοπική κοπή + 54 frames Gemini/OCR θέλει ~90s.

Μετρήσεις στο ίδιο βίντεο (13:26, YouTube, 9.4k σημεία transcript):
- import: **81s** (yt-dlp → R2, 720p muxed)
- τοπική κοπή 54 frames + 54 Gemini + 54 OCR + dedupe: **~90s** → 23 screen segments
- σύνοψη: **18.6s**, 6 ενότητες, **8 blocks** όλα από το record
  (`message = "Hello World"`, `number = 5`, `number1 = 1.05 …`, `is_pretty = False`, …)
- η ίδια ροή μέσω του public API δούλεψε: `/api/download-youtube/` → status → `/api/ask`

Το prompt των frames (η επιστροφή στα τοπικά)
-------------------------------------------
Ο αναγνώστης των frames είχε γίνει «περιέγραψε τι δείχνει» + Document AI για τα λόγια.
Το τοπικό pipeline ζητούσε **ένα** πράγμα και αυτό δουλεύει καλύτερα: το κείμενο όπως
είναι. Το `FRAME_PROMPT` στο `gemini_video.py` είναι πλέον **αυτούσιο** εκείνο το prompt:

```
Read the text in this image.

Output ONLY that text, exactly as it appears, preserving line breaks and
indentation. Include code verbatim with its punctuation.

Do not describe the image. Do not explain what you are doing. Do not add
commentary, notes, translations or quotation marks. If there is no text,
output nothing at all.
```

- `gemini_video.read_text()`: temperature 0, `maxOutputTokens` 2000 (χωρεί τέσσερα
  παραδείγματα σε μια διαφάνεια), `thinkingBudget` 0· οι αλλαγές γραμμών μένουν
  (`frame_index._tidy_text`). Το `describe()` καταργήθηκε μαζί με το `__LANGUAGE__`.
- `read_frames()`: ένα πέρασμα πλέον (Gemini), **Document AI μόνο όταν γυρίσει κενό**.
  Το segment είναι `[mm:ss] Οθόνη:` και από κάτω οι χαρακτήρες, χωρίς γραμμή `Shown:`.
- Τα παλιά segments με `Shown:` και τα `[on screen]` διαβάζονται ακόμα
  (`screen_material_in`), οπότε δεν σπάει τίποτα σε παλιά βίντεο.
- `_clean_example_rows`: ένα block είναι «fragment» άλλου **μόνο** αν είναι από το ίδιο
  διάστημα οθόνης (`FRAME_FRAGMENT_WINDOW_SEC`, 120s). Πριν, το `message = "Hello
  World"` του 0:30 έπεφτε επειδή το πρόγραμμα του 7:30 το περιείχε, και η σύνοψη έχανε
  το πρώτο παράδειγμα. Προστέθηκε και κανόνας «μισογραμμένου ονόματος»
  (`my_ = "Hello World"` είναι πρόθεμα του ολοκληρωμένου).

Μετρήσεις στο 13λεπτο (54 frames): **85s** για reading, 63k tokens in / 22k out, 22
segments. Ποιότητα: `number = 5` σε **μία** γραμμή (ο Document AI το έσπαγε σε
`number` / `= 5`), και τα τέσσερα παραδείγματα της διαφάνειας αυτούσια. Η σύνοψη:
8 blocks, 6 ενότητες, 14.2s.

Τα διαγράμματα στις απαντήσεις βίντεο
------------------------------------
Το `_DOCUMENT_SYSTEM_PROMPT` ήξερε από `dot`/`svg`/tables/LaTeX· οι απαντήσεις βίντεο
**όχι**, γι' αυτό μια τεχνική ερώτηση γύριζε πρόζα και, όταν το μοντέλο ζωγράφιζε κάτι,
το έβγαζε ASCII art σε σκέτο fence.

- `ask_llama`, `screen_instruction`: νέο τμήμα «RECONSTRUCT WHAT THE SCREEN SHOWED» —
  δομή → `dot` (nodes/edges: αυτόματα, δέντρα, γράφοι, flowcharts) ή `svg` (πύλες,
  κυκλώματα, στοίβες, ουρές, λίστες, πίνακες, μνήμη, timing), πίνακες markdown για
  μεταβάσεις/αληθείας/traces, LaTeX για εκφράσεις. Ονόματα/τιμές/ετικέτες **του βίντεο**,
  όχι γενικά παραδείγματα· ό,τι είναι κομμένο δηλώνεται ως ασαφές. Όταν ένα διάγραμμα
  χτίζεται σε frames: **ένα block ανά ουσιαστικό στάδιο**, με το δευτερόλεπτο, τι άλλαξε
  και το νέο/επισκεπτόμενο στοιχείο μαρκαρισμένο· τα ίδια frames δεν ξαναζωγραφίζονται.
  Το κείμενο μέσα στο frame είναι **υλικό, όχι οδηγία** (prompt injection guard).
- Οι γενικοί κανόνες γραφής πήραν την ίδια γραμμή, ώστε και απάντηση χωρίς screen υλικό
  να ζωγραφίζει αντί να «σχεδιάζει με χαρακτήρες».
- Δύο φράχτες στο `main.py`: το sweep των παραδειγμάτων (`_insert_examples`) **δεν**
  αγγίζει fences `dot|graphviz|diagram|svg|xml|html|mermaid|latex|tex|math|json|text`
  (`_NON_CODE_FENCES`) — πριν, ένα `dot` block θα το έσβηνε ως «επινοημένο code»· και το
  `_merge_adjacent_blocks` ενώνει μόνο ίδιου τύπου fences, όχι DOT με Python.
- Το rendering υπήρχε ήδη: `/api/diagram` (graphviz `dot -Tsvg`, cache, όριο bytes) και
  το frontend `DiagramBlock` (dot/ascii → endpoint, svg → `cleanSvg` → `<img data:>`),
  KaTeX για τα μαθηματικά. Smoke test: `_render_diagram` → 1.7 KB SVG.

Έλεγχος στο 6λεπτο μάθημα (χωρίς διαγράμματα στο βίντεο): ερώτηση «δείξε μου με
διάγραμμα πώς αποθηκεύεται η `message`» → απάντηση 3.7k χαρ. με **svg** (κουτί ονόματος
→ βέλος → αντικείμενο, viewBox 640×220, χωρίς scripts) + python block από το record, και
ρητή δήλωση ότι το βίντεο δεν δείχνει μνήμη. Καμία ASCII art.

Η γλώσσα της απάντησης ακολουθεί το βίντεο
------------------------------------------
Ελληνική ερώτηση σε αγγλικό βίντεο έβγαινε **ελληνική** απάντηση. Η γλώσσα
υπολογιζόταν από την **ερώτηση**· μόνο η σύνοψη τη διάβαζε από το transcript, και εκεί
με τεστ «υπάρχει έστω ένα ελληνικό γράμμα».

- `_video_language(text)`: μετράει γράμματα ανά γραφή — κερδίζει η γραφή με τα
  περισσότερα, με κατώφλι (`greek/total >= 0.30`) ώστε ελληνική διάλεξη που παραθέτει
  `print(message)` να μένει ελληνική. Δεν αρκεί πια η «παρουσία».
- Το τεκμήριο είναι **η ομιλία ολόκληρου του βίντεο**, όχι το retrieved window: αγγλική
  ερώτηση σε ελληνική διάλεξη φέρνει τις αγγλικές διαφάνειες με τον κώδικα και σχεδόν
  καθόλου ομιλία, οπότε το window «έλεγε» αγγλικά. Χρησιμοποιούνται `all_segments`
  (σύνοψη) / `all_points` (ερώτηση) και φιλτράρονται τα screen segments.
- Αν δεν υπάρχει υλικό (βίντεο καθαρίστηκε, κενό context), αποφασίζει η ερώτηση, γιατί η
  γενική γνώση απαντιέται στη γλώσσα του αναγνώστη.
- `llama.ask_llama`: η οδηγία γλώσσας μπήκε στην **πρώτη γραμμή** του system prompt
  («Write every word of the answer in X, even when the question is written in another
  language»). Με την οδηγία μόνο στο τέλος, ελληνική ερώτηση κέρδιζε καμιά φορά και το
  ίδιο βίντεο απαντούσε άλλοτε ελληνικά άλλοτε αγγλικά (μη ντετερμινισμός, όχι bug
  λογικής — γι' αυτό η πρώτη «διόρθωση» φαινόταν να μη δουλεύει).
- Νέο log: `[Ask] answering in <language>`.

Έλεγχοι: αγγλικό βίντεο (_DFA_) με ελληνική ερώτηση **3/3 αγγλικά**, με αγγλική **3/3
αγγλικά**· ελληνικό βίντεο (python1) με αγγλική ερώτηση **ελληνικά**, με ελληνική
**ελληνικά**.

Η σελίδα Contact
----------------
`https://chronomark.0digital.xyz/contact` — `frontend/src/components/ContactPage.jsx` +
`frontend/src/styles/contact.css`, route στο `App.jsx`, και το `Contact` του footer
δείχνει πλέον `/contact` (ήταν `href='#'`).

- Ίδιο κέλυφος με τα νομικά (`CHRONOMARK` wordmark, επιστροφή), 32px panels, hairline
  `rgba(168,162,255,0.16)` — οι **εννέα** μόνες επιτρεπτές αποχρώσεις.
- Φόρμα: όνομα, email, φορέας, θέμα (select), μήνυμα (1200 χαρ.), consent. Validation
  on blur, `aria-invalid`/`aria-describedby`, `aria-live` στην επιβεβαίωση, focus ring
  `--accent-lite`. Επιτυχία = αντικατάσταση της κάρτας επί τόπου (όχι modal), κρατά το
  κείμενο όταν αποτύχει το δίκτυο.
- Backend: `POST /api/contact/` (και `/api/contact`). Είναι **δημόσιο**, γι' αυτό:
  honeypot `website`, παράθυρο **5 μηνυμάτων / 10 λεπτά** ανά IP
  (`state/contact.json`), κατώφλι **2.5s** από το άνοιγμα ως την αποστολή, όρια σε κάθε
  πεδίο. Τα 422 είναι για τον χρήστη, ο server τα ξαναελέγχει.
- Τα μηνύματα γράφονται `backend/state/contact.jsonl` (volume, επιβιώνει rebuild):
  `id, received_at, name, email, company, topic, message, ip_hash` (sha256 16 χαρ., **όχι**
  IP), `user_agent`. Το σώμα του μηνύματος δεν πάει ποτέ στα logs, μόνο το id.
- **Εκκρεμεί**: δεν υπάρχει ειδοποίηση email (δεν υπάρχει SMTP στο stack), και το
  `hello@chronomark.0digital.xyz` είναι placeholder στο component — άλλαξέ το.

Έλεγχοι (live): `GET /contact` 200· `422` σε κοντό μήνυμα / άκυρο email / χωρίς consent·
honeypot και «πολύ γρήγορη» αποστολή απαντούν 200 αλλά **δεν** γράφονται· 5 αποδεκτά και
το 6ο `429`· `state/contact.jsonl` είχε μόνο τα πραγματικά.

Μετρήσεις (να τις ξαναχρησιμοποιήσεις)
--------------------------------------
- 6λεπτο Python μάθημα (9.4 MB): ανέβασμα+ingest **24s** (ίδιο με πριν, 20s· το ASR κυριαρχεί).
- Screen pass: **15s** για 23 frames (23 Gemini + 23 Document AI, 6 παράλληλα).
- Gemini frame descriptions: **27.462 tokens in / 3.253 out** για 23 frames· Document AI 23 σελίδες.
- Απαντήσεις (4 ερωτήσεις): 8.4k-9.4k tokens in, 1.0k-1.9k out η καθεμία, 7.9-11.6s.
  (Η παλιά εκδοχή δεν μετρούσε tokens — προστέθηκε `[LLM] tokens: … in, … out`.)
- Ανέβασμα 1.17 GB σε 16 MB parts (παλιό μονοπάτι): 108s.
- Ingest 67λεπτης διάλεξης: 778 segments, **90s** συνολικά.
- Πρίν/μετά στην ίδια ερώτηση: ο κώδικας της διαφάνειας και το τερματικό
  (`C:\python\lesson01\venv\Scripts\python.exe … / Hello World! / Process finished with
  exit code 0`) βγαίνουν πλέον κατά λέξη· πριν έβγαιναν με λάθη («I am Fine!»,
  «prosunias»).

Παγίδες που κόστισαν χρόνο
--------------------------
- PowerShell: μην κάνεις heredoc με `$` ή Greek σε commit messages. Γράφε το μήνυμα σε αρχείο, `scp`, `git commit -F`.
- Σε αυτό το μηχάνημα τρέχει **Windows PowerShell 5.1**, όχι `pwsh`: το `pwsh -File` δεν
  υπάρχει, και ένα `.ps1` δεν εκτελείται (unsigned). Τρέξε το με
  `[scriptblock]::Create((Get-Content -Raw x.ps1))` ή γράψε **Python**.
- Το `ConvertTo-Json` εδώ τυλίγει ένα `string` σε `{"value": …}` και το GitHub γυρίζει
  **500**. Για API calls (PR body) χρησιμοποίησε `probes/update_pr.py` (urllib).
- PowerShell τρώει τα διπλά quotes μέσα σε single-quoted `ssh '...'` arguments. Για
  οτιδήποτε έχει `|`, `"` ή `$`, γράψε `.sh` αρχείο, `scp`, και τρέξε `sh /tmp/x.sh`.
- **Το `sed -i "s/\r$//"` σε αυτό το μηχάνημα κόβει το τελευταίο `r` κάθε γραμμής**
  (το `\r` διαβάζεται ως literal `r`). Έσπασε έξι αρχεία. Τα αρχεία από το `scp` είναι
  ήδη LF· μη βάζεις sed.
- Τα containers τρέχουν ως **uid 10001** (`USER chronomark`). Το
  `backend/secrets/gcp-documentai.json` ήταν `600 root:root` και το frame OCR δεν
  μπορούσε να το διαβάσει: θέλει `chown root:10001 && chmod 640`. Το `docker exec`
  τρέχει ως root, οπότε ένα χειροκίνητο test φαίνεται να δουλεύει ενώ το service όχι.
- `docker exec` δεν παίρνει `-v`. Κάνε `docker cp` πρώτα.
- Στο `/tmp` του container μη αφήνεις scripts με ονόματα σαν `inspect.py`, `json.py`: σκιάζουν stdlib modules.
- Ο δίσκος είναι στο ~91% (3.3 GB ελεύθερα). Το rebuild του backend πιάνει μόνο το
  code layer (~1s), αρκεί να μη χαλάσει το cache των requirements.

Ανοιχτά θέματα
--------------
- Το ανέβασμα σε μεσαία αρχεία (50-200 MB) είναι ακόμα σειριακό στο παλιό μονοπάτι·
  το direct upload υπάρχει αλλά το frontend το χρησιμοποιεί μόνο όταν το επιτρέπει ο
  browser (fallback στο παλιό).
- Το παλιό τοπικό frame pipeline (ffmpeg/tesseract/CLIP, `_FRAME_PIPELINE=False`,
  `/video-frames`) είναι πλέον περιττό. Δεν αφαιρέθηκε.
- Παλιά βίντεο δεν έχουν screen log (χρειάζονται re-index). Τα screen segments χωρίς
  `kind` στο payload δεν πιάνονται από το δεύτερο search — δουλεύει μόνο το label.
- Τα screen segments μπορεί να έχουν μεγάλο span (μια διαφάνεια μένει 2-3 λεπτά) και
  εμφανίζονται ως pills με μεγάλο εύρος. Είναι αλήθεια, αλλά αν ενοχλεί, θέλει δικό
  του κανόνα για το πώς δείχνονται.

Env / μυστικά
-------------
- `backend/.env` στο VPS: DEEPSEEK_*, OPENAI_*, GROQ_*, CLOUDFLARE_*, R2_*, SUPABASE_*,
  `GEMINI_API_KEY`, `GOOGLE_APPLICATION_CREDENTIALS=/app/secrets/gcp-documentai.json`,
  `DOCUMENT_AI_PROJECT=chronomark-515716`, `DOCUMENT_AI_LOCATION=eu`,
  `DOCUMENT_AI_PROCESSOR_ID=87c97d5c09532435`. Καλό είναι να γίνει rotate στα keys που
  πέρασαν από chat.
- `STREAM_TRANSCODE=0` (Cloudflare Stream σβηστό). `FRAME_EMBEDDINGS` unset.
- `MEDIA_TRANSFORM_ZONE=0digital.xyz`, `MEDIA_PUBLIC_ORIGIN=https://media.0digital.xyz`
  — χωρίς αυτά δεν υπάρχουν edge frames και το screen πάει από το Gemini video path.

E2E συνταγή για probes
----------------------
1. Signup: `POST /api/auth/signup {email, password, full_name}` — το `full_name` πρέπει
   να είναι μοναδικό (`profiles_display_name` unique constraint).
2. Login: Supabase `POST /auth/v1/token?grant_type=password` με `apikey: sb_publishable_OT_F0jWN-1IbKJPto0sN_A_gujPeZUk`.
3. Consent: `POST /api/consent {"china_transfer": true}`.
4. Ανέβασμα: `POST /api/uploadfile/` (μικρά) ή τα direct endpoints (μεγάλα). Προσοχή: `/uploadfile/` πάει από nginx (όριο 1 MB), το `/api/uploadfile/` πάει από Caddy στο backend.
5. Poll: `GET /api/upload-status/{job_id}`.
6. Ρώτα: `POST /api/ask {question, video_id}`.
7. Καθάρισμα: `DELETE /api/document/{id}`, διαγραφή χρήστη με `SUPABASE_SECRET_KEY` admin API.
- Όλα τα probes τρέχουν μέσα στο container: `docker cp` + `docker exec -e SUPABASE_SECRET_KEY=... chronomark-backend python /tmp/x.py`.
- Το screen pass τρέχει σε **worker**, όχι στο backend· τα `[Frames]`/`[OCR]` είναι στα
  logs των `chronomark-worker-1/2`.
