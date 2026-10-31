# Bookshelf Bot: A book inventory tool

Take a photo of a pile of books: Bookshelf Bot reads the spines, lets you edit what it got wrong, and gives you a digital library you can explore!

At my last count in 2016, my family owned over 2,000 books. I don't live at home anymore and rather miss being surrounded by my fabulous collection. This is a fun way to keep track of what I have, more practically avoid buying duplicates, and (soon) identify trends and patterns in my collection.

**Live demo:**

<!-- screenshots + demo video go here -->

## How it works

```
Upload a photo → Gemini API call → review output & any flagged books → saved to SQLite database → Explore library
```

```mermaid
flowchart TB
    subgraph browser["Browser"]
        scan["Scan form"]
        review["Review table"]
        manual["Manual form"]
        library["Library and shelf<br/>search runs here"]
    end

    subgraph server["Next.js server"]
        scanShelf["scanShelf"]
        save["saveBooks, addBook"]
        clearLibrary["clearLibrary"]
        gemini["gemini.ts"]
        extraction["extraction.ts<br/>Zod check"]
        books["books.ts<br/>skips duplicates"]
        db["db.ts<br/>Prisma"]
    end

    api(["Gemini API"])
    sqlite[("SQLite")]

    scan -->|photo| scanShelf --> gemini
    gemini <-->|"photo, JSON"| api
    gemini -->|JSON| extraction
    extraction -->|"books and flags"| review
    review -->|"approved rows"| save
    manual -->|"title, author"| save
    save --> books
    books <--> db <--> sqlite
    books -->|"all books"| library
    library -->|"clear all"| clearLibrary --> db
```

1. **Upload.** Drop in a shelf photo up to 14 MB. It goes to a Next.js Server Action which calls the Gemini API to extract the titles and authors.
2. **Extract.** Gemini (`gemini-3.5-flash-lite` by default) returns JSON that follows a schema: title, author and a flag of `ok`, `unsure` or `missing` to describe the extraction.
3. **Clean.** Zod does a first pass on checking the output (trim, drop duplicates, fix flags that contradict themselves ex. a "missing" book that has a title is changed to "unsure".)
4. **Final Review.** The user gets an editable table. Books where the model was unsure or info is missing (ex. if the book spine is partially obscured) are yellow and red, and user must manually approve them before they are added.
5. **Save.** Approved rows go into SQLite database. Duplicates in your library will not be added, whatever their capitalisation, spacing, accents or punctuation (Ex. "Ana María and the Fox" is recognised as a duplicate of "Ana Maria and the Fox").
6. **Browse.** Search ignores accents and punctuation, so "pg wodehouse marquez" is able to find "P.G. Wodehouse"


## Design decisions

**User verifies scans before saving**
Sometimes the model gets it wrong. Common situations: pictures with low lighting, odd angles, partially obscured spines, spines where author's name is in smaller or odd font, spines where only the author's last name is visible (particularly common).

Some of these cases could be circumvented by adding another layer - connection to a service like OpenLibrary where you can cross-reference a book's metadata. See "Planned Features" for more on this.


**SQLite over hosted database**
I made this to track my own household's books, so a hosted database felt unnecessary. Using a local SQLite file keeps things free and easy to move around—just copy the file and you have the whole library. The downside is that it only handles one user at a time and would need a server with persistent storage if I ever deploy it, which is a tradeoff I'm happy with for now.

Scroll down for instructions if you want to run this locally.

## Planned features

**Getting book metadata**
Right now the app only stores what's physically on the spine. Connecting to an external source like Open Library would help act as a safety net when the vision model is unsure or gets a partial read. Cross-referencing the extracted text against a real database lets the app fill in gaps automatically (for example, turning `"Pride and Prejudice"` by `"Austen"` into `"Jane Austen"`).

**Data visualization**
Getting book metadata would also opens up data visualizations of the collection—things like genre breakdowns, topics, authors, and publication eras. The foundation for this is in the "data" tab seen in the demo.

**Eval pipeline for VLM**
I want to add a small evaluation setup to actually measure how well different prompts and models perform, instead of just eyeballing outputs. The plan is to build a labeled test set of shelf photos—including easy ones, blurry or glare-heavy shots, and partially obscured spines—and run each combination a few times to check consistency. Tracking precision, recall, and latency across those runs will let me pick the right model and prompt based on real numbers, tweak prompts and models for lower-quality photos, and overall achieve better results.

## Building with Claude

I built this project with Claude, and the main thing I had to push back on was unnecessary bloat and its habit of solving problems I didn't actually have yet. A few examples stood out:

* **Photo uploads:** Next.js has a default request size cap, so Claude wrote a whole resizing pipeline with quality settings and edgecases. 

...the actual fix was a single line in `next.config.ts` raising the limit to 14 MB

* **Confidence scores:** Claude had Gemini return a 0-to-1 confidence score for every book. That one number ended up needing a schema field, a clamping function for out-of-range values, a cutoff for pre-selecting checkboxes in the review UI, and a database column. 

Ultimately the user just needs to know what to trust and what to review. So I replaced the float with three flags (`ok`, `unsure`, `missing`). 

**Unused latency tracking:** Without me asking, Claude also started wiring up model response-time tracking and adding "seconds" fields to the upload flow. None of it was displayed anywhere or used to make decisions—it was just dead code. I pulled it out and kept that idea for the standalone evaluation script mentioned in Planned Features, where comparing model speeds actually makes sense.

My takeaway is to be specific and blunt in your Agent instructions. "Build only what is explicitly asked for." 
"Always flag any extra edge cases you notice in your response instead of silently implementing them."

It's hard to pre-empt the specifics of an agent's decisions (ex. that it would go for a confidence score over a simple flag) so the other takeaway is to rely more heavily on planning mode and avoid having to "measure once, cut twice."
 
## Running locally

You need Node 20+ and a Gemini API key ([free from Google AI Studio](https://aistudio.google.com/apikey)).

This repo holds several projects, so the clone below fetches only the `bookshelf-bot` folder:

```
1. Clone the project
2. You need a Gemini API key ([free from Google AI Studio](https://aistudio.google.com/apikey))
3. Paste your key into GEMINI_API_KEY in the .env.example file, and change the filename to .env
4. `npm install` to install dependencies
5. `npm run db:migrate`
6. `npm run dev`

```

