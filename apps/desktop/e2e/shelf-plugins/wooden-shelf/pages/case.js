const CLOTH = ["#5b2e2a", "#2f4a46", "#3b3f5c", "#6a5a2f", "#4a3a4f", "#7a4530"];

/** The same book has the same spine every time. */
const number = (text) => [...text].reduce((sum, letter) => (sum * 31 + letter.codePointAt(0)) >>> 0, 7);

readaware.onChange(({ books }) => {
  const shelf = document.getElementById("case");
  shelf.replaceChildren(
    ...books.map(({ id, title, author }) => {
      const spine = document.createElement("div");
      spine.className = "spine";
      spine.setAttribute("role", "button");
      spine.tabIndex = 0;
      spine.setAttribute("aria-label", author ? `${title}, ${author}` : title);
      const cloth = document.createElement("span");
      const look = number(title);
      cloth.textContent = title;
      cloth.style.background = CLOTH[look % CLOTH.length];
      cloth.style.height = `${140 + (look % 48)}px`;
      // Its line is as wide as the spine, which centers the title and lets a long one end in an ellipsis.
      cloth.style.width = cloth.style.lineHeight = `${30 + (look % 17)}px`;
      spine.append(cloth);
      const open = () => readaware.send({ open: id });
      spine.addEventListener("click", open);
      spine.addEventListener("keydown", (event) => {
        if (event.key === "Enter") open();
      });
      return spine;
    }),
  );
});
