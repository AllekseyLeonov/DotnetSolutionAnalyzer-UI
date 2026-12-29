# API schema

Shows the JSON created by [ApiAnalyzer](../analyzer/README.md): endpoints, the graph of calls and returns of each of them, middleware, filters and the path of exceptions. It runs entirely in the browser, the file is not sent anywhere.

## Usage

```powershell
npm install
npm run dev
```

Requires Node 22.12 or newer. The page opens at `http://localhost:5173`. There you can click "Show sample" or open your own file. To create one, run this in the folder that contains `analyzer` and `ui`:

```powershell
dotnet run --project analyzer/src/ApiAnalyzer.Cli -- <API folder> --out schema.json
```

The file must have version 2 (with returns). The UI asks to create a file again if it came from an older analyzer.

The last opened schema is kept in the `localStorage` of the browser. "Close schema" removes it.

`npm test` runs the tests, `npm run build` puts static files into `dist/`.

## How to read the graph

**Methods and groups**

- A rectangle is a method. Methods of one type share a dashed frame, and its title says what the type is: a controller, a service from DI or an ordinary class.
- The method with a thick border is the controller action.
- A green rounded block is an interface with several implementations, an arrow leads to each of them. The labels on the arrows show the lifetime and "default": the implementation the container gives for an ordinary injection.
- The vertical dashed line separates what runs before the endpoint: middleware and everything it calls. A method called by both middleware and the endpoint is drawn on both sides.
- Filters belong to the endpoint, so they are to the right of the line, in a frame of their own.

**Arrows**

- A solid arrow is a call, a dotted one means that the method is passed as a delegate and may be called.
- "−" at the start of an arrow folds the whole branch: the called method and everything reachable only through it. What other visible places also call stays. The arrow is replaced by "+" with the name of the method and the number of methods behind it. ⚠ there means that an exception is thrown inside.
- "«" next to the name of a method or a group folds all branches that go out of it at once, and "»" unfolds them. For a group these are only the arrows that leave it: calls between its own methods stay.
- A blue dashed arrow is a return. A method lists all its `return` statements, and each has its own arrow back to the caller. "end of method" means that it ran to the end without a `return`. If there are no returns, the method always throws or does not finish.
- A short red arrow is an exception. Every `throw` has its own arrow, which ends right outside the block. To see where the exception is caught, click it in the panel on the right.

**Hiding and dragging**

- The eye next to the name of a method hides its exceptions, returns and notes. The eye next to the name of a group hides the methods inside it. Middlewares start hidden.
- Arrows are not merged: as many stay as there were, each with its own point, including exception arrows. Calls between methods of one group are hidden together with them.
- Point at a red arrow to see the exception and the line, even when the content is hidden.
- Methods and groups can be dragged. A group moves as a whole, and its frame adjusts to a method dragged past its edge. Arrows follow, but do not go around other blocks and may pass under them.
- The line before the endpoint moves when a block is pushed against it.
- Everything folded, hidden and moved is remembered for each endpoint until the page is reloaded. "Reset layout" undoes the moves.

**Buttons above the graph**

- "Fold all" leaves only the pipeline, the filters and the action, then branches unfold one level at a time. "Unfold all" opens every branch.
- "Hide all" presses the eye on every group and every method: a group opened after that shows only the names of its methods. "Show all" opens everything, including Middlewares.
- These buttons show the graph from the start, because everything in it changes places.

**Panel on the right**

- Click a method to see where it is, what it returns, what calls it and which endpoints lead to it.
- Click an exception to highlight the path from where it is caught to the `throw` and unfold the arrows it goes through. Hidden content stays hidden: the group is highlighted instead of the method.

## Structure

- `src/schema/`: types, file validation, grouping and search of endpoints.
- `src/graph/`: turning the schema into a graph, folding branches, hiding content, layout (computed by ELK), moving, exception paths, reverse lookup. There is no React here, and everything is covered by tests.
- `src/components/`: the interface.

The types in `src/schema/types.ts` mirror the analyzer's `ApiSchema.cs`: change both files when the format changes. The sample is updated from the same folder:

```powershell
dotnet run --project analyzer/src/ApiAnalyzer.Cli -- sample --out ui/src/schema/sample.json
```
