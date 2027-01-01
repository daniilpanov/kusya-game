#!/bin/bash

set -e

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m' # No Color

# Print header
echo -e "${GREEN}=== Running Kusya Game Tests ===${NC}"
echo -e "${YELLOW}Running ActParser tests...${NC}"

# Run ActParser tests
echo "Running js/lib/act/act-parser.test.js..."
node js/lib/act/act-parser.test.js
echo -e "${GREEN}✓ ActParser tests passed!${NC}"

echo -e "${YELLOW}Running ActSerializer tests...${NC}"
echo "Running js/lib/act/act-serializer.test.js..."
node js/lib/act/act-serializer.test.js
echo -e "${GREEN}✓ ActSerializer tests passed!${NC}"

echo -e "${YELLOW}Running ast-editor tests...${NC}"
echo "Running js/lib/act/ast-editor.test.js..."
node js/lib/act/ast-editor.test.js
echo -e "${GREEN}✓ ast-editor tests passed!${NC}"

echo -e "${YELLOW}Running action-specs tests...${NC}"
echo "Running js/action-specs.test.js..."
node js/action-specs.test.js
echo -e "${GREEN}✓ action-specs tests passed!${NC}"

echo -e "${YELLOW}Running script-module tests...${NC}"
echo "Running js/scripts/script-module.test.js..."
node js/scripts/script-module.test.js
echo -e "${GREEN}✓ script-module tests passed!${NC}"

echo -e "${YELLOW}Running script-runner tests...${NC}"
echo "Running js/scripts/script-runner.test.js..."
node js/scripts/script-runner.test.js
echo -e "${GREEN}✓ script-runner tests passed!${NC}"

echo -e "${YELLOW}Running anchor tests...${NC}"
echo "Running js/lib/layout/anchor.test.js..."
node js/lib/layout/anchor.test.js
echo -e "${GREEN}✓ anchor tests passed!${NC}"

echo -e "${YELLOW}Running background-style tests...${NC}"
echo "Running js/lib/layout/background-style.test.js..."
node js/lib/layout/background-style.test.js
echo -e "${GREEN}✓ background-style tests passed!${NC}"

echo -e "${YELLOW}Running auth-errors tests...${NC}"
echo "Running js/lib/auth-errors.test.js..."
node js/lib/auth-errors.test.js
echo -e "${GREEN}✓ auth-errors tests passed!${NC}"

echo -e "${YELLOW}Running editor-context tests...${NC}"
echo "Running js/editor-context.test.js..."
node js/editor-context.test.js
echo -e "${GREEN}✓ editor-context tests passed!${NC}"

echo -e "${YELLOW}Running editor-files tests...${NC}"
echo "Running js/editor-files.test.js..."
node js/editor-files.test.js
echo -e "${GREEN}✓ editor-files tests passed!${NC}"

echo -e "${YELLOW}Running drag-binding tests...${NC}"
echo "Running js/lib/scene/drag-binding.test.js..."
node js/lib/scene/drag-binding.test.js
echo -e "${GREEN}✓ drag-binding tests passed!${NC}"

echo -e "${YELLOW}Running stage-state tests...${NC}"
echo "Running js/lib/scene/stage-state.test.js..."
node js/lib/scene/stage-state.test.js
echo -e "${GREEN}✓ stage-state tests passed!${NC}"

echo -e "${YELLOW}Running scene-order tests...${NC}"
echo "Running js/lib/scene/scene-order.test.js..."
node js/lib/scene/scene-order.test.js
echo -e "${GREEN}✓ scene-order tests passed!${NC}"

echo -e "${YELLOW}Running import consistency tests...${NC}"
echo "Running js/tests/imports.test.js..."
node js/tests/imports.test.js
echo -e "${GREEN}✓ import consistency tests passed!${NC}"
echo -e "${YELLOW}Running flow-graph tests...${NC}"
echo "Running js/lib/flow/flow-graph.test.js..."
node js/lib/flow/flow-graph.test.js
echo -e "${GREEN}✓ flow-graph tests passed!${NC}"

echo -e "${YELLOW}Running flow-layout tests...${NC}"
echo "Running js/lib/flow/flow-layout.test.js..."
node js/lib/flow/flow-layout.test.js
echo -e "${GREEN}✓ flow-layout tests passed!${NC}"

echo -e "${YELLOW}Running expressions tests...${NC}"
echo "Running js/lib/expressions/expressions.test.js..."
node js/lib/expressions/expressions.test.js
echo -e "${GREEN}✓ expressions tests passed!${NC}"

echo -e "${YELLOW}Running humanize tests...${NC}"
echo "Running js/lib/expressions/humanize.test.js..."
node js/lib/expressions/humanize.test.js
echo -e "${GREEN}✓ humanize tests passed!${NC}"

echo -e "${YELLOW}Running condition-builder tests...${NC}"
echo "Running js/lib/expressions/condition-builder.test.js..."
node js/lib/expressions/condition-builder.test.js
echo -e "${GREEN}✓ condition-builder tests passed!${NC}"

echo -e "${YELLOW}Running progress-save tests...${NC}"
echo "Running js/lib/save/progress-save.test.js..."
node js/lib/save/progress-save.test.js
echo -e "${GREEN}✓ Progress-save tests passed!${NC}"

echo -e "${YELLOW}Running resource-manager tests...${NC}"
echo "Running js/resource-manager.test.js..."
node js/resource-manager.test.js
echo -e "${GREEN}✓ resource-manager tests passed!${NC}"

echo -e "${YELLOW}Running assistant MCP tests...${NC}"
echo "Running assistant/mcp-server.test.js..."
node assistant/mcp-server.test.js
echo -e "${GREEN}✓ Assistant MCP tests passed!${NC}"

echo -e "${YELLOW}Running mobile layout tests...${NC}"
echo "Running js/tests/mobile-layout.test.js..."
node js/tests/mobile-layout.test.js
echo -e "${GREEN}✓ Mobile layout tests passed!${NC}"

echo -e "${YELLOW}Running integration tests...${NC}"
echo "Running js/tests/integration.test.js..."
node js/tests/integration.test.js
echo -e "${GREEN}✓ integration tests passed!${NC}"

echo -e "${YELLOW}Running runtime error tests...${NC}"
echo "Running js/tests/runtime-errors.test.js..."
node js/tests/runtime-errors.test.js
echo -e "${GREEN}✓ runtime error tests passed!${NC}"

echo -e "${YELLOW}Running game versions tests...${NC}"
echo "Running js/game-versions.test.js..."
node js/game-versions.test.js
echo -e "${GREEN}✓ game versions tests passed!${NC}"

echo "Running js/lib/scene/scene-save-queue.test.js..."
node js/lib/scene/scene-save-queue.test.js
echo -e "${GREEN}✓ scene save queue tests passed!${NC}"

echo -e "${YELLOW}Running store write tests...${NC}"
echo "Running api/store-write.test.php..."
php api/store-write.test.php
echo -e "${GREEN}✓ store write tests passed!${NC}"

echo "Running api/game-versions.test.php..."
php api/game-versions.test.php
echo -e "${GREEN}✓ tier info tests passed!${NC}"

echo -e "${GREEN}=== All tests passed! ===${NC}"