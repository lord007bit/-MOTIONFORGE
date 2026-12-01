# MOTIONFORGE
## THE MOTION GRAPHICS & VISUAL EFFECTS UNIVERSE
### Master Project Brief — Architecture & Project Structure Mapping

**Document purpose:** Product definition, scope establishment, technical direction and project structure planning.

**Platform:** Browser-based web application  
**Product category:** Professional motion graphics, animation, compositing and visual effects software  
**Development approach:** GitHub Skills-assisted, incremental, test-driven engineering  
**Current phase:** Project acknowledgement and architecture mapping ONLY

---

# 1. PROJECT VISION

MOTIONFORGE is an ambitious, independent creative software application designed to provide a unified environment for creating, animating, composing, simulating and rendering sophisticated visual experiences.

The vision is to build a genuine motion-design and visual-effects production environment that combines several interconnected creative disciplines:

- 2D motion graphics.
- Keyframe animation and procedural motion.
- Advanced animation graphs.
- Layer-based compositing.
- Node-based visual effects.
- Animated typography.
- Particle systems and procedural simulations.
- Audio-reactive visual design.
- 3D motion design and scene composition.
- GPU-accelerated rendering.
- Video and image-sequence export.

The application should provide a coherent creative workflow rather than a collection of disconnected tools.

A user should be able to start with an empty composition, create visual elements, animate their properties, construct complex effects, combine 2D and 3D content, synchronize animation with audio and produce a finished visual output.

All these operations must be connected through a consistent project-document architecture, animation system, scene evaluation system and rendering pipeline.

## Product philosophy

MotionForge must be an independent creative product.

It must NOT attempt to recreate existing applications feature-for-feature, copy their interfaces, or reproduce their entire workflows.

Established creative applications may be considered for understanding professional workflows and identifying general usability expectations. However, MotionForge must develop its own:

- Product identity.
- Creative workflow.
- Application architecture.
- Interaction patterns.
- Interface design language.
- Visual editing experience.
- Rendering architecture.
- System integration.

The objective is to build an original and cohesive creative instrument, not a clone of After Effects, Blender, a conventional node compositor or a game engine.

---

# 2. PRODUCT DEFINITION

MOTIONFORGE is a project-based creative production application organized around five interconnected activities.

### 2.1 CREATE

Users can construct the visual elements required for their compositions.

This includes:

- Shapes and vector-style elements.
- Text and typography.
- 2D visual objects.
- 3D objects and scene elements.
- Particle emitters.
- Procedural elements.
- Imported visual assets.
- Cameras and lighting elements.

### 2.2 ANIMATE

Users can control how objects and properties change over time.

This includes:

- Keyframes.
- Multiple animation tracks.
- Interpolation.
- Animation curves.
- Easing controls.
- Transform animation.
- Procedural animation.
- Expressions or equivalent deterministic parameter-driven systems.
- Motion synchronization.

### 2.3 COMPOSE

Users can combine visual elements and construct complex visual scenes.

This includes:

- Layer-based composition.
- 2D and 3D composition.
- Masks.
- Blend modes.
- Effects.
- Render passes.
- Node-based visual operations.
- Scene and composition organization.

### 2.4 SIMULATE

Users can create procedural visual phenomena.

This includes:

- Particle emission.
- Particle forces.
- Turbulence.
- Motion trails.
- Procedural patterns.
- Fluid-like visual effects.
- Smoke-like visual effects.
- Audio-reactive behaviours.

These systems must use actual computational models and deterministic algorithms wherever appropriate, rather than decorative simulations pretending to represent real simulation capabilities.

### 2.5 RENDER

Users can turn their projects into finished visual outputs.

This includes:

- Real-time composition previews.
- Still-image rendering.
- Image-sequence rendering.
- Video rendering.
- Render settings.
- Render queues.
- Export progress.
- Error handling.
- Recovery and resource cleanup.

These five activities must operate on the same underlying project and creative data.

---

# 3. ESTABLISHED PRODUCT SCOPE

The following capabilities define the intended long-term product.

They are requirements for the complete application, not features that must all be implemented immediately.

## 3.1 Project and document system

The application requires a robust project-document architecture.

Required capabilities:

- Create projects.
- Configure compositions.
- Configure dimensions and frame rates.
- Organize assets and visual elements.
- Save and reopen projects.
- Versioned project format.
- Project validation.
- Asset references and management.
- Autosave and recovery.
- Undo and redo.
- Safe handling of missing or unsupported assets.
- Project migration when document formats change.

A project must remain editable after saving and reopening.

The project document must be independent of the renderer's internal runtime objects.

## 3.2 Professional creative workspace

The application must provide a cohesive creative workspace.

Major interface areas may include:

- Main application shell.
- Project and asset browser.
- Composition viewport.
- Timeline and track editor.
- Layer and object hierarchy.
- Properties and inspector panels.
- Animation graph editor.
- Node-based editor.
- Effect controls.
- 3D viewport.
- Render and export interface.
- Contextual tool panels.

The architecture should support configurable panels and workspace layouts.

Do not assume that every panel must be visible simultaneously.

The final interface should be professionally designed, information-dense where appropriate and comfortable for extended creative work.

## 3.3 Composition viewport and object manipulation

Required capabilities:

- Composition display.
- Zoom and pan.
- Selection.
- Multi-selection.
- Object transformation.
- Position, scale, rotation and opacity.
- Anchor or pivot controls.
- Alignment and distribution.
- Snapping and guides.
- Bounding boxes and handles.
- Viewport overlays.
- Accurate interaction with transformed objects.
- Preview quality controls.

Object manipulation must update the underlying project document and be reflected in the timeline and renderer.

## 3.4 Timeline and animation system

The timeline is one of MotionForge's central systems.

Required capabilities:

- Multi-track timeline.
- Multiple animatable objects.
- Keyframe creation and editing.
- Property-based animation.
- Timeline scrubbing.
- Playback and pause.
- Frame stepping.
- Playback boundaries.
- Track organization.
- Keyframe selection and movement.
- Interpolation modes.
- Easing.
- Animation curves.
- Graph visualization.
- Frame-accurate evaluation.
- Time and frame conversion.

The system must support deterministic evaluation at arbitrary timeline positions.

Animation results must not depend on how quickly the browser happens to render frames.

## 3.5 Advanced animation graph

This is distinct from the timeline's keyframe interface.

Required capabilities:

- Curve visualization.
- Bezier handles.
- Tangent editing.
- Interpolation controls.
- Speed and value visualization where appropriate.
- Multiple animated properties.
- Curve navigation.
- Graph selection and editing.
- Consistent evaluation with the animation engine.

Investigate whether expressions and procedural animation should use a restricted, safe expression language rather than unrestricted JavaScript execution.

## 3.6 2D composition and compositing

Required capabilities:

- Layer-based composition.
- Layer ordering.
- Visibility and locking.
- Opacity.
- Transform hierarchy.
- Blend modes.
- Masks.
- Alpha compositing.
- Effect stacks.
- Composition nesting where appropriate.
- Image and vector-style elements.
- Render-pass management.

The architecture should allow the compositing engine to process visual operations independently of interface components.

## 3.7 Node-based visual effects editor

MotionForge must eventually include a genuine node-based visual processing environment.

Required capabilities:

- Node creation.
- Node deletion.
- Node connections.
- Port and parameter definitions.
- Visual graph navigation.
- Node selection.
- Connection validation.
- Graph serialization.
- Graph evaluation.
- Dependency management.
- Invalid graph detection.
- Cycle detection or explicit cycle-handling rules.
- Node parameters.
- Preview of intermediate outputs.
- Integration with the compositing system.

Potential node categories include:

- Input nodes.
- Image and texture nodes.
- Transform nodes.
- Color operations.
- Blur and distortion.
- Masks.
- Blend operations.
- Procedural generators.
- Particle-related operations.
- Output nodes.

The node editor must actually execute the connected graph. It must not be a decorative visual editor with disconnected controls.

Animation graphs and visual-processing graphs must be separate systems with clearly defined integration points.

## 3.8 Typography and kinetic text

Required capabilities:

- Text creation and editing.
- Font selection and asset handling.
- Text layout.
- Character and word spacing.
- Alignment.
- Text transformations.
- Text styling.
- Animated text properties.
- Character-based animation.
- Word-based animation.
- Line-based animation.
- Staggered animation.
- Kinetic typography presets or reusable behaviours.
- Text rendering and compositing integration.

The architecture should allow typography to participate in the same animation and composition systems as other visual objects.

## 3.9 Particle systems and procedural effects

Required capabilities:

- Particle emitters.
- Particle birth and lifetime.
- Position and velocity.
- Acceleration.
- Forces.
- Gravity.
- Directional forces.
- Turbulence.
- Particle size.
- Particle colour.
- Opacity over lifetime.
- Rotation.
- Trails.
- Instancing.
- Collision capabilities where practical.
- Deterministic random seeds.
- Simulation reset.
- Simulation caching where appropriate.

Potential visual effects include:

- Sparks.
- Dust.
- Energy fields.
- Floating particles.
- Trails.
- Explosions.
- Procedural abstract effects.
- Smoke-like visual effects.
- Fluid-like visual effects.

Do not promise physically accurate fluids, smoke or volumetric simulations merely because particle systems exist.

Define which effects are artistic approximations, which are procedural simulations and which require more sophisticated numerical methods.

## 3.10 Audio and audio-reactive animation

Required capabilities:

- Audio import.
- Audio playback.
- Timeline synchronization.
- Audio waveform or equivalent visualization.
- Frequency analysis.
- Amplitude analysis.
- Frequency-band extraction.
- Beat-related analysis where feasible.
- Mapping audio parameters to visual properties.
- Audio-driven particle behaviour.
- Audio-driven typography.
- Audio-driven transforms.
- Deterministic parameter mapping when replaying a defined analysis result.

Investigate browser audio-processing capabilities and limitations.

## 3.11 3D motion-design environment

The application must eventually support integrated 3D motion design.

Required capabilities:

- 3D scenes.
- Geometry.
- Mesh objects.
- Materials.
- Textured surfaces.
- Transform hierarchies.
- Cameras.
- Lighting.
- Shadows.
- Scene organization.
- 3D animation.
- Camera animation.
- Object animation.
- Material animation.
- Depth and perspective.
- 3D-to-2D composition integration.
- Render passes.

The initial 3D scope should focus on motion design and scene composition, not unrestricted modelling, sculpting or CAD.

## 3.12 Advanced rendering and GPU computation

Rendering is a foundational system, not simply an export button.

Investigate:

- WebGPU rendering.
- WebGPU compute capabilities.
- WGSL shader development.
- WebGL2 fallback.
- Rendering backend abstraction.
- GPU resource management.
- Texture management.
- Render targets.
- Framebuffers.
- Compositing passes.
- Offscreen rendering.
- Render scheduling.
- GPU and CPU synchronization.
- Memory management.
- Context/device loss recovery.
- Performance profiling.

The system must be designed so that advanced GPU effects can be introduced without rewriting the entire application.

## 3.13 Rendering and export

Required capabilities:

- Still-image export.
- PNG and JPEG export.
- PNG image sequences.
- Video encoding.
- Supported video container generation.
- Frame scheduling.
- Frame-rate handling.
- Resolution settings.
- Quality settings.
- Render queue.
- Render progress.
- Export cancellation.
- Error reporting.
- Resource cleanup.
- Export verification.

Investigate WebCodecs and appropriate container-muxing solutions.

Do not assume that browser video encoding automatically produces a valid MP4 or WebM file.

Support must be based on verified browser capabilities and actual export tests.

---

# 4. PRODUCT BOUNDARIES

MotionForge must maintain a focused product identity.

### Included

- Motion graphics.
- 2D animation.
- 3D motion design.
- Keyframe animation.
- Animation graphs.
- Layer-based composition.
- Node-based visual processing.
- Particle systems.
- Procedural effects.
- Kinetic typography.
- Audio-reactive visuals.
- Cameras and lighting.
- GPU rendering.
- Image and video export.

### Explicitly outside the initial product scope

- Full professional nonlinear video editing.
- Complete Blender-equivalent modelling and sculpting.
- CAD and engineering design.
- Full game-engine development.
- Full professional audio production.
- Cloud-based collaborative editing.
- Cloud rendering farms.
- AI image or video generation.
- General-purpose machine-learning functionality.

These exclusions do not prohibit future extensions, but they must not interfere with the established core product.

---

# 5. TECHNICAL DIRECTION

The following is the proposed technical direction. Validate it before finalizing the architecture.

## 5.1 Application technologies

Potential foundation:

- React.
- TypeScript.
- Vite.
- Modern CSS and a controlled design system.
- Web Workers.
- IndexedDB.

## 5.2 Rendering technologies

Investigate:

- WebGPU.
- WGSL.
- WebGL2 fallback.
- Three.js for 3D scene management.
- Appropriate 2D rendering and composition technologies.
- Custom rendering abstractions where required.

Do not introduce libraries simply because they are popular.

Evaluate whether they fit the required functionality, performance and architectural boundaries.

## 5.3 Animation technologies

Investigate the requirements for a custom deterministic animation engine.

The engine should support:

- Explicit time evaluation.
- Frame-accurate animation.
- Interpolation.
- Easing.
- Keyframe evaluation.
- Animation curves.
- Property binding.
- Hierarchical transforms.
- Procedural animation.
- Consistent results during scrubbing and rendering.

## 5.4 Audio technologies

Investigate the Web Audio API and its integration with the animation timeline.

## 5.5 Export technologies

Investigate:

- WebCodecs.
- Appropriate muxing libraries.
- Image encoding.
- Frame scheduling.
- Worker-based encoding pipelines where supported.

## 5.6 Storage technologies

Investigate:

- IndexedDB.
- Project serialization.
- Asset storage.
- Autosave.
- Recovery.
- Document versioning.
- Asset integrity.

## 5.7 Testing technologies

Investigate:

- Vitest.
- Playwright.
- Appropriate browser-based rendering tests.
- Screenshot comparison.
- GPU capability testing.
- Performance profiling.

These are candidates, not mandatory dependencies. Explain any alternative choices.

---

# 6. ARCHITECTURAL REQUIREMENTS

The architecture must support the complete product without forcing unrelated systems into a single tightly coupled codebase.

Investigate and propose appropriate boundaries for:

1. Application shell.
2. Design system and interface components.
3. Project/document core.
4. Asset management.
5. Scene and object system.
6. Animation engine.
7. Timeline system.
8. Composition engine.
9. Node graph system.
10. Effects engine.
11. Particle and simulation engine.
12. Typography system.
13. Audio engine.
14. 3D scene engine.
15. Rendering engine.
16. GPU abstraction and resource management.
17. Export and media pipeline.
18. Storage and recovery.
19. Testing and quality infrastructure.

These are architectural responsibilities, not a requirement to create eighteen separate packages.

Determine the appropriate package boundaries based on actual dependency relationships.

## 6.1 Project-document architecture

Propose a versioned document model that can represent:

- Project settings.
- Compositions.
- Layers.
- Objects.
- Transform properties.
- Animation tracks.
- Keyframes.
- Animation curves.
- Effects.
- Node graphs.
- Assets.
- Audio references.
- 3D scenes.
- Cameras.
- Lights.
- Render settings.

The document model must not depend on React components or GPU runtime objects.

## 6.2 Evaluation architecture

Define how project data is transformed into evaluated visual state.

Consider:

- Timeline evaluation.
- Animation evaluation.
- Property resolution.
- Transform hierarchy.
- Scene evaluation.
- Effect graph evaluation.
- Compositing.
- Rendering.

Explicitly identify the order of operations and dependencies.

## 6.3 Rendering architecture

Propose a rendering pipeline that supports:

- Real-time preview.
- Offline frame rendering.
- 2D and 3D content.
- Effects.
- Compositing.
- GPU compute.
- Multiple render passes.
- Export.

The rendering architecture must be separated from the UI and project-document model.

## 6.4 Performance architecture

Consider:

- Large projects.
- Many animated objects.
- High-resolution compositions.
- Large particle counts.
- Multiple effects.
- GPU memory consumption.
- Worker communication.
- Asset loading.
- Rendering latency.
- Preview quality.
- Resource cleanup.

Avoid premature optimization, but design the architecture so performance problems can be measured and addressed.

---

# 7. VISUAL AND INTERACTION DESIGN DIRECTION

Visual quality is equally important to functional quality.

MotionForge should look and feel like a premium professional creative application.

## 7.1 Visual identity

Proposed design direction:

- Deep graphite and near-black workspace.
- Sophisticated neutral surfaces.
- Carefully restrained accent colours.
- Refined typography.
- High information density without clutter.
- Precise spacing.
- Professional icons.
- Consistent visual hierarchy.
- Purposeful motion and transitions.
- High-quality visual previews.

Avoid:

- Generic SaaS dashboard layouts.
- Excessive gradients.
- Cartoonish controls.
- Oversized decorative cards.
- Randomly coloured panels.
- Unnecessary glass effects.
- AI-generated-looking interface patterns.
- Inconsistent iconography.
- Decorative elements that reduce workspace efficiency.

## 7.2 Interaction quality

Investigate:

- Keyboard shortcuts.
- Contextual menus.
- Drag-and-drop.
- Precise selection.
- Direct manipulation.
- Multi-selection.
- Property editing.
- Dockable panels where justified.
- Zoom and navigation.
- Undo and redo.
- Tooltips.
- Responsive controls.
- Accessible interaction patterns.

Every visible control must have meaningful behaviour.

## 7.3 Viewport quality

The composition viewport should be a central creative area.

It must support:

- Accurate rendering.
- Zoom and pan.
- Selection feedback.
- Transformation handles.
- Guides.
- Grid and snapping.
- Preview quality controls.
- Scene navigation where applicable.

---

# 8. QUALITY AND ACCEPTANCE PHILOSOPHY

Visual and functional quality must be treated as equally important.

Proposed acceptance weighting:

- Visual quality: 50%.
- Functional quality: 50%.

Each milestone should independently achieve at least 85/100 in both dimensions, alongside passing all mandatory functional tests.

## Functional acceptance

Evaluate:

- Correctness.
- Reliability.
- Actual feature operation.
- Project persistence.
- Rendering accuracy.
- Interaction quality.
- Performance.
- Error handling.
- Browser compatibility.
- Regression safety.

## Visual acceptance

Evaluate:

- Professional design.
- Layout hierarchy.
- Typography.
- Consistency.
- Spacing.
- Panel usability.
- Viewport presentation.
- Timeline presentation.
- Node graph readability.
- Rendering quality.
- Interaction polish.

Do not mark a feature complete merely because its interface exists.

A node editor must execute its graph.

A timeline must actually control animation.

A particle system must generate and evaluate particles.

A rendering interface must produce actual output.

An export feature must generate verifiable files.

---

# 9. TESTING AND VERIFICATION REQUIREMENTS

The complete application must eventually include:

### Unit testing

- Mathematics.
- Time conversion.
- Interpolation.
- Animation evaluation.
- Transform calculations.
- Graph validation.
- Particle calculations.
- Compositing calculations.
- Serialization.

### Integration testing

- Project and animation engine.
- Timeline and evaluator.
- Scene and renderer.
- Nodes and compositing.
- Audio and animation.
- GPU backend and rendering.
- Export and frame pipeline.

### Functional testing

Verify actual creative workflows from user interaction through final output.

### Rendering testing

- Frame correctness.
- Visual regressions.
- Layer ordering.
- Alpha handling.
- Effect output.
- 3D scene rendering.
- Resolution accuracy.

### Persistence testing

- Save.
- Reload.
- Autosave.
- Recovery.
- Document migration.
- Missing asset handling.

### Performance testing

- Frame times.
- Memory usage.
- GPU resource usage.
- Large project behaviour.
- Particle scaling.
- Export performance.

### End-to-end testing

Test complete workflows rather than isolated screens.

All critical features must have reproducible verification procedures.

---

# 10. NON-NEGOTIABLE ENGINEERING RULES

1. No fake functionality.
2. No decorative-only editors.
3. No unimplemented features presented as completed.
4. No unnecessary libraries.
5. No uncontrolled architectural complexity.
6. No premature implementation of advanced systems.
7. No dependency on browser frame rate for deterministic animation evaluation.
8. No project data trapped inside UI or renderer objects.
9. No GPU-only architecture without a realistic fallback strategy.
10. No video export claims without actual encoding and container verification.
11. No unverified scientific or physical simulation claims.
12. No breaking previously completed functionality during expansion.
13. No ignoring failing tests.
14. No sacrificing visual quality for implementation speed.
15. No sacrificing functional quality for attractive presentation.
16. No proceeding to dependent work when mandatory prerequisites fail.
17. No claiming successful implementation without evidence.

---

# 11. LONG-TERM PRODUCT EXPECTATION

The completed MotionForge application should provide an integrated environment in which users can:

1. Create a new visual project.
2. Build compositions using shapes, text and visual assets.
3. Organize elements into layers and scenes.
4. Animate properties using keyframes.
5. Refine movement using animation graphs.
6. Construct sophisticated 2D compositions.
7. Build node-based visual effects.
8. Create animated typography.
9. Generate procedural particle effects.
10. Synchronize visuals with music.
11. Build 3D scenes.
12. Animate cameras, lights, materials and objects.
13. Combine 2D and 3D visual content.
14. Use GPU-accelerated effects.
15. Preview compositions.
16. Render individual frames.
17. Export image sequences.
18. Export supported video formats.
19. Save, reopen and continue editing projects.

The finished product must be cohesive, extensible and genuinely usable.

---

# 12. DEVELOPMENT ORGANIZATION

The anticipated development methodology consists of:

- One initial project-structure and architecture-planning phase.
- One GitHub Skills acquisition and application-planning phase.
- Twelve incremental development stages.
- One final comprehensive product audit and correction stage.

The eventual twelve stages must collectively cover the entire established product scope.

The stage structure is not being finalized in this document. It should be derived from the actual project architecture, dependencies, technical feasibility and the final skill application plan.

Do not arbitrarily split features just to reach twelve stages.

Do not omit established capabilities because they are difficult.

---

# 13. CURRENT TASK — ACKNOWLEDGEMENT AND PROJECT STRUCTURE MAPPING

## IMPORTANT: READ THIS SECTION CAREFULLY

You are currently being given the complete MotionForge product brief.

Your assignment is to understand the product and produce a comprehensive proposed project structure.

**YOU ARE NOT AUTHORIZED TO START BUILDING THE APPLICATION.**

Do not begin implementation.

Do not generate application source code.

Do not install dependencies.

Do not initialize or modify the project implementation.

Do not create the application UI.

Do not start implementing rendering, animation or any other feature.

Do not clone GitHub skill repositories.

Do not create the `.skills/` directory yet.

Do not independently begin the GitHub Skills acquisition process.

The only current task is project acknowledgement, technical analysis and structural planning.

## TASK A — Acknowledge the project

Confirm that you have understood:

- The complete MotionForge vision.
- The product identity.
- The established feature scope.
- The product boundaries.
- The proposed technology direction.
- The technical challenges.
- The visual quality requirements.
- The functional requirements.
- The testing expectations.
- The twelve-stage development intention.

Identify any ambiguities or important technical decisions that require later validation.

Do not silently remove or reinterpret requirements.

## TASK B — Analyze technical dependencies

Identify how the major subsystems depend on one another.

For example:

- The timeline depends on the project model and animation engine.
- The animation engine must be independent of browser rendering frequency.
- The renderer consumes evaluated project state.
- The node graph feeds the visual processing pipeline.
- The audio system communicates with animation parameters.
- The particle engine integrates with the scene and rendering systems.
- The export system depends on deterministic frame evaluation and rendering.

Produce a dependency analysis that identifies foundational systems, dependent systems and potential architectural bottlenecks.

## TASK C — Propose the complete project architecture

Recommend the most appropriate architecture for the entire MotionForge application.

Explain:

- Application architecture.
- Major system boundaries.
- Core data flow.
- Project-document structure.
- Animation architecture.
- Rendering architecture.
- GPU abstraction.
- Storage architecture.
- Worker architecture.
- Testing architecture.
- Export architecture.

Explain the purpose and responsibility of each major subsystem.

Distinguish logical architectural modules from actual independently maintained packages.

Do not create unnecessary micro-packages.

## TASK D — Produce the complete proposed directory structure

Provide a detailed project directory tree.

It should account for the complete long-term product, including:

- Application shell.
- UI and design system.
- Project core.
- Asset management.
- Timeline.
- Animation engine.
- Scene engine.
- Composition.
- Node graph.
- Effects.
- Typography.
- Particles and procedural simulation.
- Audio.
- 3D systems.
- Rendering.
- GPU infrastructure.
- Export.
- Persistence.
- Testing.
- Documentation.
- Development and quality tooling.

For each major folder, explain:

1. What belongs there.
2. What does not belong there.
3. Which other systems it depends on.
4. Why that boundary exists.

Do not create files or folders in the workspace. Present the proposed structure in your response only.

## TASK E — Identify technical risks and feasibility questions

Identify the most challenging aspects of the project.

At minimum, evaluate:

- WebGPU availability.
- WebGL2 fallback.
- GPU compute.
- Large particle simulations.
- Deterministic timeline evaluation.
- Complex compositing graphs.
- 3D scene integration.
- Browser memory limitations.
- Video encoding and container generation.
- Project serialization.
- High-resolution rendering.
- Performance on different hardware.

Classify risks by severity and suggest how each should be validated during later development.

Clearly distinguish confirmed browser capabilities, proposed architectural decisions and unresolved assumptions.

## TASK F — Preliminary development dependency map

Provide a logical ordering of the major systems.

Identify:

- What must be implemented first.
- What can be developed independently.
- What requires foundational systems.
- What should not be attempted prematurely.
- Which systems need technical prototypes before full implementation.

Do not create the final twelve-stage development prompts. That will happen after the GitHub Skills workflow and architecture review.

## TASK G — Initial acceptance framework

Explain how the project should eventually verify visual and functional quality equally.

Identify the major testing categories and the evidence that should accompany milestone completion.

Do not claim that anything has already been tested or implemented.

---

# 14. REQUIRED RESPONSE FORMAT

Organize your response into the following sections:

1. Project acknowledgement.
2. Product understanding and scope interpretation.
3. Technical architecture proposal.
4. Major subsystem responsibilities.
5. Complete proposed directory structure.
6. Core data flow and subsystem dependencies.
7. Technology choices and alternatives.
8. Technical risks and feasibility questions.
9. Preliminary implementation dependency map.
10. Testing and quality acceptance framework.
11. Outstanding architectural decisions.
12. Final summary and readiness for the next workflow step.

Your answer must be sufficiently detailed for another engineer to understand and review the proposed architecture.

Be specific. Avoid generic descriptions such as "create a modular architecture" without explaining the actual modules, responsibilities and relationships.

If a technology choice is uncertain, explain the uncertainty rather than presenting an assumption as a proven fact.

Do not add unnecessary features beyond the established product vision.

---

# FINAL AUTHORIZATION BOUNDARY

**CURRENT AUTHORIZATION: ACKNOWLEDGEMENT + ARCHITECTURE + PROJECT STRUCTURE PROPOSAL ONLY.**

You are not authorized to write application code or start implementation.

When finished, present the complete proposed project structure and technical analysis.

Then stop and wait for further instructions.

The next action will be for the project owner to review your proposed structure and provide it for a separate GitHub Skills research and selection process.

Do not proceed independently.

---

**MOTIONFORGE**

*Build a new creative production universe. Make every system real. Make every interaction meaningful. Make the visual experience exceptional.*
