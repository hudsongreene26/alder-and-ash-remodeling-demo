// One entry per row of the brief's imagery table (CLAUDE.md > Imagery).
// All images are AI stand-ins from Figma AI (gemini-3.1-flash-lite-image), used as Customer Content
// under the Figma AI Terms. Keep the "sample" labels on the page. width/height are the source file's.
import heroAfterKitchen from "../assets/images/hero-after-kitchen.jpg";
import heroBeforeKitchen from "../assets/images/hero-before-kitchen.jpg";
import projectOakBrassKitchen from "../assets/images/project-oak-brass-kitchen.jpg";
import projectGalleyKitchen from "../assets/images/project-galley-kitchen.jpg";
import projectBathroom from "../assets/images/project-bathroom.jpg";
import projectAddition from "../assets/images/project-addition.jpg";
import projectBathroomTub from "../assets/images/project-bathroom-tub.jpg";
import projectAdditionSunroom from "../assets/images/project-addition-sunroom.jpg";
import aboutWorkbench from "../assets/images/about-workbench.jpg";

const source = "Figma AI (gemini-3.1-flash-lite-image)";
const license = "Customer Content under Figma AI Terms (figma.com/legal/ai-terms)";

export const images = {
  heroAfterKitchen: {
    file: "hero-after-kitchen.jpg", src: heroAfterKitchen, alt: "", role: "hero, finished state",
    width: 1376, height: 768, figmaNode: "21:308", source, license,
  },
  heroBeforeKitchen: {
    file: "hero-before-kitchen.jpg", src: heroBeforeKitchen, alt: "", role: "hero, before state",
    width: 1376, height: 768, figmaNode: "21:310", source, license,
  },
  projectOakBrassKitchen: {
    file: "project-oak-brass-kitchen.jpg", src: projectOakBrassKitchen,
    alt: "Sample image: oak and brass kitchen with island", role: "gallery, kitchen",
    width: 1200, height: 896, figmaNode: "2:244", source, license,
  },
  projectGalleyKitchen: {
    file: "project-galley-kitchen.jpg", src: projectGalleyKitchen,
    alt: "Sample image: light oak galley kitchen", role: "gallery, kitchen",
    width: 928, height: 1152, figmaNode: "2:68", source, license,
  },
  projectBathroom: {
    file: "project-bathroom.jpg", src: projectBathroom,
    alt: "Sample image: tiled walk-in shower with oak floating vanity", role: "gallery, bathroom",
    width: 1376, height: 768, figmaNode: "2:250", source, license,
  },
  projectAddition: {
    file: "project-addition.jpg", src: projectAddition,
    alt: "Sample image: living room addition with oak beams and glass doors", role: "gallery, addition",
    width: 1376, height: 768, figmaNode: "2:255", source, license,
  },
  projectBathroomTub: {
    file: "project-bathroom-tub.jpg", src: projectBathroomTub,
    alt: "Sample image: bathroom with freestanding tub and oak double vanity", role: "gallery, bathroom",
    width: 1264, height: 848, figmaNode: "45:66", source, license,
  },
  projectAdditionSunroom: {
    file: "project-addition-sunroom.jpg", src: projectAdditionSunroom,
    alt: "Sample image: oak-clad sunroom addition with glass doors and stone patio", role: "gallery, addition",
    width: 1264, height: 848, figmaNode: "45:67", source, license,
  },
  aboutWorkbench: {
    file: "about-workbench.jpg", src: aboutWorkbench,
    alt: "Sample image: oak workbench with a tape measure, pencil and hand plane", role: "About section (no people)",
    width: 1152, height: 928, figmaNode: "47:66", source, license,
  },
};

export default images;
