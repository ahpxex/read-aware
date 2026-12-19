import { expect, test } from "bun:test";
import { findTransformTransitions } from "./check-transition-properties";

const found = (source: string) =>
  findTransformTransitions("fixture.tsx", source).map(({ line, transition, moves }) => ({ line, transition, moves }));

test("a transform transition on an element moved by translate, scale or rotate utilities is reported", () => {
  expect(
    found(
      [
        "const a = <div className={cn('transition-[transform,opacity]', open ? 'translate-x-0' : 'translate-x-full')} />;",
        "const b = <div className='transition-[opacity,transform] scale-95' />;",
        "const c = cn('md:transition-[transform]', 'hover:-rotate-3');",
        "const d = <div className={`transition-[transform] ${open ? '-translate-y-2' : ''}`} />;",
      ].join("\n"),
    ),
  ).toEqual([
    { line: 1, transition: "transition-[transform,opacity]", moves: "translate-x-0" },
    { line: 2, transition: "transition-[opacity,transform]", moves: "scale-95" },
    { line: 3, transition: "transition-[transform]", moves: "rotate-3" },
    { line: 4, transition: "transition-[transform]", moves: "translate-y-2" },
  ]);
});

test("lists that name the moved properties, the shorthand utility and inline transforms pass", () => {
  expect(
    found(
      [
        "const a = <div className={cn('transition-[translate,opacity]', open ? 'translate-x-0' : 'translate-x-full')} />;",
        "const b = <div className='transition-transform scale-95' />;",
        "const c = <div style={{ transform: `translateX(${x}px)` }} className='transition-[transform,width]' />;",
        "const d = <div className='transition-[opacity,translate,scale] translate-y-2 scale-95' />;",
      ].join("\n"),
    ),
  ).toEqual([]);
});

test("class names of different elements are not read together", () => {
  expect(
    found(
      [
        "const a = (",
        "  <div className='transition-[transform]'>",
        "    <span className='translate-x-2' />",
        "  </div>",
        ");",
      ].join("\n"),
    ),
  ).toEqual([]);
});
